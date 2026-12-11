// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Ownable} from "openzeppelin-contracts/access/Ownable.sol";
import {Ownable2Step} from "openzeppelin-contracts/access/Ownable2Step.sol";
import {IERC20} from "openzeppelin-contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "openzeppelin-contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "openzeppelin-contracts/utils/math/Math.sol";
import {SafeCast} from "openzeppelin-contracts/utils/math/SafeCast.sol";
import {ReentrancyGuard} from "openzeppelin-contracts/utils/ReentrancyGuard.sol";
import {NaryxPriceRelay} from "./NaryxPriceRelay.sol";
import {StocksChain} from "./StocksChain.sol";

/// @notice Isolated-margin perpetuals per symbol with an LP USDC pool as every trader's counterparty. Each position
/// locks its margin and a capped maximum profit from free LP balance at open, so a payout never exceeds what is
/// locked. There is no funding. Maintenance, fee and PnL are measured on entry notional; PnL rounds toward the LP,
/// fees and maintenance round up.
contract NaryxIsolatedPerp is Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;
    using SafeCast for uint256;

    uint256 public constant MIN_LEVERAGE_BPS = 10_000;
    uint256 public constant MAX_LEVERAGE_BPS = 1_000_000;
    uint256 public constant MAX_MAINTENANCE_BPS = 5000;
    uint256 public constant MAX_TAKER_FEE_BPS = 100;
    uint256 public constant MAX_PROFIT_BPS_LIMIT = 100_000;
    uint256 public constant MAX_POSITIONS_PAGE = 100;
    uint256 private constant BPS = 10_000;

    enum Side {
        Long,
        Short
    }

    enum Status {
        None,
        Open,
        Closed,
        Liquidated
    }

    struct MarketConfig {
        uint32 maxLeverageBps;
        uint16 maintenanceBps;
        uint16 takerFeeBps;
        uint32 maxProfitBps;
        uint32 maxPriceAgeSeconds;
        bool paused;
        uint128 openInterestCapAtoms;
    }

    struct Market {
        MarketConfig config;
        bool listed;
        uint128 openInterestAtoms;
    }

    struct Position {
        address owner;
        address delegate;
        bytes32 symbol;
        Side side;
        Status status;
        uint16 maintenanceBps;
        uint16 takerFeeBps;
        uint64 openedAt;
        uint128 margin;
        uint128 notional;
        uint128 entryPriceE8;
        uint128 maxProfit;
        uint128 payout;
    }

    IERC20 public immutable usdc;
    NaryxPriceRelay public immutable relay;

    /// LP-owned USDC: funded liquidity plus fees and trader losses, minus trader profits.
    uint256 public lpBalance;
    /// Sum of open positions' maximum profit, reserved out of lpBalance.
    uint256 public lockedProfit;
    /// Sum of open positions' margin.
    uint256 public totalMargin;
    uint256 public nextPositionId = 1;

    mapping(bytes32 symbol => Market) private _markets;
    mapping(uint256 positionId => Position) private _positions;
    mapping(address owner => uint256[]) private _positionsByOwner;

    error UnauthorizedCaller();
    error InvalidAddress();
    error InvalidConfiguration();
    error InvalidAmount();
    error MarketNotListed(bytes32 symbol);
    error MarketPaused(bytes32 symbol);
    error InvalidLeverage(uint256 leverageBps);
    error OpenInterestCapExceeded(uint256 openInterestAtoms, uint256 capAtoms);
    error InsufficientLiquidity(uint256 freeAtoms, uint256 requiredAtoms);
    error LiquidatableAtOpen();
    error PositionNotOpen(uint256 positionId);
    error NotLiquidatable(uint256 positionId);

    event MarketConfigured(bytes32 indexed symbol, MarketConfig config);
    event LiquidityFunded(address indexed funder, uint256 amount);
    event LiquidityWithdrawn(address indexed to, uint256 amount);
    event PositionOpened(
        uint256 indexed positionId,
        address indexed owner,
        address indexed delegate,
        bytes32 symbol,
        Side side,
        uint256 margin,
        uint256 notional,
        uint256 entryPriceE8,
        uint256 openFee,
        uint256 maxProfit,
        uint256 liquidationPriceE8
    );
    event PositionClosed(
        uint256 indexed positionId,
        address indexed owner,
        address indexed caller,
        bool liquidated,
        uint256 markPriceE8,
        int256 pnl,
        uint256 closeFee,
        uint256 payout
    );

    constructor(address owner_, IERC20 usdc_, NaryxPriceRelay relay_) Ownable(owner_) {
        StocksChain.requireSupported();
        if (address(usdc_) == address(0) || address(relay_) == address(0)) revert InvalidAddress();
        usdc = usdc_;
        relay = relay_;
    }

    function configureMarket(bytes32 symbol, MarketConfig calldata config) external onlyOwner {
        if (
            config.maxLeverageBps < MIN_LEVERAGE_BPS || config.maxLeverageBps > MAX_LEVERAGE_BPS
                || config.maintenanceBps == 0 || config.maintenanceBps >= MAX_MAINTENANCE_BPS
                || uint256(config.maintenanceBps) * config.maxLeverageBps >= BPS * BPS
                || config.takerFeeBps > MAX_TAKER_FEE_BPS || config.maxProfitBps == 0
                || config.maxProfitBps > MAX_PROFIT_BPS_LIMIT || config.maxPriceAgeSeconds == 0
        ) revert InvalidConfiguration();
        Market storage market = _markets[symbol];
        market.config = config;
        market.listed = true;
        emit MarketConfigured(symbol, config);
    }

    function fundLiquidity(uint256 amount) external nonReentrant {
        if (amount == 0) revert InvalidAmount();
        usdc.safeTransferFrom(msg.sender, address(this), amount);
        lpBalance += amount;
        emit LiquidityFunded(msg.sender, amount);
    }

    function withdrawLiquidity(uint256 amount, address to) external onlyOwner nonReentrant {
        if (to == address(0)) revert InvalidAddress();
        uint256 free = freeLiquidity();
        if (amount == 0 || amount > free) revert InsufficientLiquidity(free, amount);
        lpBalance -= amount;
        usdc.safeTransfer(to, amount);
        emit LiquidityWithdrawn(to, amount);
    }

    function open(bytes32 symbol, Side side, uint256 marginAtoms, uint256 leverageBps, address owner_, address delegate)
        external
        nonReentrant
        returns (uint256 positionId)
    {
        if (owner_ == address(0)) revert InvalidAddress();
        Market storage market = _markets[symbol];
        (uint256 notional, uint256 maxProfit, uint256 fee) = _openTerms(market, symbol, side, marginAtoms, leverageBps);
        (uint256 entryPriceE8,) = relay.latest(symbol, market.config.maxPriceAgeSeconds);

        positionId = nextPositionId++;
        _positions[positionId] = Position({
            owner: owner_,
            delegate: delegate,
            symbol: symbol,
            side: side,
            status: Status.Open,
            maintenanceBps: market.config.maintenanceBps,
            takerFeeBps: market.config.takerFeeBps,
            openedAt: uint64(block.timestamp),
            margin: marginAtoms.toUint128(),
            notional: notional.toUint128(),
            entryPriceE8: entryPriceE8.toUint128(),
            maxProfit: maxProfit.toUint128(),
            payout: 0
        });
        _positionsByOwner[owner_].push(positionId);
        market.openInterestAtoms += notional.toUint128();
        lockedProfit += maxProfit;
        totalMargin += marginAtoms;
        lpBalance += fee;

        usdc.safeTransferFrom(msg.sender, address(this), marginAtoms + fee);
        _emitOpened(positionId, fee);
    }

    function close(uint256 positionId) external nonReentrant returns (uint256 payout) {
        Position storage position = _openPosition(positionId);
        if (msg.sender != position.owner && msg.sender != position.delegate) revert UnauthorizedCaller();
        payout = _settle(positionId, position, _mark(position.symbol), false);
    }

    function liquidate(uint256 positionId) external nonReentrant returns (uint256 payout) {
        Position storage position = _openPosition(positionId);
        uint256 markE8 = _mark(position.symbol);
        if (!_isLiquidatable(position, markE8)) revert NotLiquidatable(positionId);
        payout = _settle(positionId, position, markE8, true);
    }

    function freeLiquidity() public view returns (uint256) {
        return lpBalance - lockedProfit;
    }

    function openFee(bytes32 symbol, uint256 marginAtoms, uint256 leverageBps) external view returns (uint256) {
        Market storage market = _markets[symbol];
        if (!market.listed) revert MarketNotListed(symbol);
        return _fee(marginAtoms * leverageBps / BPS, market.config.takerFeeBps);
    }

    function pnl(uint256 positionId, uint256 priceE8) public view returns (int256) {
        Position storage position = _positions[positionId];
        return pnlAt(position.notional, position.entryPriceE8, position.side, priceE8);
    }

    function equity(uint256 positionId, uint256 priceE8) external view returns (int256) {
        return int256(uint256(_positions[positionId].margin)) + pnl(positionId, priceE8);
    }

    function isLiquidatable(uint256 positionId, uint256 priceE8) external view returns (bool) {
        Position storage position = _positions[positionId];
        if (position.status != Status.Open) return false;
        return _isLiquidatable(position, priceE8);
    }

    /// @notice What closing at `priceE8` would pay the owner: margin + pnl - close fee, clamped to
    /// [0, margin + maxProfit].
    function payoutAt(uint256 positionId, uint256 priceE8) public view returns (uint256) {
        Position storage position = _positions[positionId];
        int256 value = int256(uint256(position.margin)) + pnl(positionId, priceE8)
            - int256(_fee(position.notional, position.takerFeeBps));
        if (value <= 0) return 0;
        uint256 cap = uint256(position.margin) + position.maxProfit;
        return uint256(value) > cap ? cap : uint256(value);
    }

    function liquidationPrice(uint256 positionId) public view returns (uint256) {
        Position storage position = _positions[positionId];
        return liquidationPriceAt(
            position.margin, position.notional, position.entryPriceE8, position.maintenanceBps, position.side
        );
    }

    function getPosition(uint256 positionId) external view returns (Position memory) {
        return _positions[positionId];
    }

    function getMarket(bytes32 symbol) external view returns (Market memory) {
        return _markets[symbol];
    }

    function positionCount(address owner_) external view returns (uint256) {
        return _positionsByOwner[owner_].length;
    }

    function positionsOf(address owner_, uint256 offset, uint256 limit) external view returns (uint256[] memory ids) {
        uint256[] storage all = _positionsByOwner[owner_];
        if (limit > MAX_POSITIONS_PAGE) limit = MAX_POSITIONS_PAGE;
        if (offset >= all.length) return new uint256[](0);
        uint256 count = Math.min(limit, all.length - offset);
        ids = new uint256[](count);
        for (uint256 i; i < count; ++i) {
            ids[i] = all[offset + i];
        }
    }

    /// @notice notional * (price - entry) / entry for a long, mirrored for a short, floored toward negative infinity.
    function pnlAt(uint256 notional, uint256 entryE8, Side side, uint256 priceE8) public pure returns (int256) {
        bool gain = side == Side.Long ? priceE8 >= entryE8 : priceE8 <= entryE8;
        uint256 diff = priceE8 >= entryE8 ? priceE8 - entryE8 : entryE8 - priceE8;
        if (gain) return Math.mulDiv(notional, diff, entryE8).toInt256();
        return -Math.mulDiv(notional, diff, entryE8, Math.Rounding.Ceil).toInt256();
    }

    /// @notice Liquidatable when margin + pnl is at or below ceil(notional * maintenanceBps / 1e4).
    function isLiquidatableAt(
        uint256 margin,
        uint256 notional,
        uint256 entryE8,
        uint256 maintenanceBps,
        Side side,
        uint256 priceE8
    ) public pure returns (bool) {
        int256 equity_ = margin.toInt256() + pnlAt(notional, entryE8, side, priceE8);
        return equity_ <= Math.mulDiv(notional, maintenanceBps, BPS, Math.Rounding.Ceil).toInt256();
    }

    /// @notice The liquidation boundary: for a long the highest liquidatable price (0 if none), for a short the
    /// lowest. With cushion c = margin - maintenance and x = (c - 1) * entry / notional, a long is liquidatable
    /// exactly below entry - x and a short exactly above entry + x, because PnL rounds against the trader.
    function liquidationPriceAt(uint256 margin, uint256 notional, uint256 entryE8, uint256 maintenanceBps, Side side)
        public
        pure
        returns (uint256)
    {
        if (notional == 0) return 0;
        uint256 maintenance = Math.mulDiv(notional, maintenanceBps, BPS, Math.Rounding.Ceil);
        if (margin <= maintenance) return entryE8;
        uint256 x = Math.mulDiv(margin - maintenance - 1, entryE8, notional);
        if (side == Side.Long) return x + 1 >= entryE8 ? 0 : entryE8 - x - 1;
        return entryE8 + x + 1;
    }

    /// @notice True when `levelE8` is strictly on the losing side of entry and the position is not liquidatable one
    /// price unit beyond the level toward safety. Liquidation is monotone in price, so any liquidating price then
    /// lies at or past the level: a long is liquidated only at a price <= level, a short only at >= level.
    function liquidationClearsLevel(
        uint256 margin,
        uint256 notional,
        uint256 entryE8,
        uint256 maintenanceBps,
        Side side,
        uint256 levelE8
    ) public pure returns (bool) {
        if (side == Side.Long) {
            if (levelE8 >= entryE8) return false;
            return !isLiquidatableAt(margin, notional, entryE8, maintenanceBps, side, levelE8 + 1);
        }
        if (levelE8 <= entryE8) return false;
        return !isLiquidatableAt(margin, notional, entryE8, maintenanceBps, side, levelE8 - 1);
    }

    function _openTerms(Market storage market, bytes32 symbol, Side side, uint256 marginAtoms, uint256 leverageBps)
        private
        view
        returns (uint256 notional, uint256 maxProfit, uint256 fee)
    {
        if (!market.listed) revert MarketNotListed(symbol);
        MarketConfig memory config = market.config;
        if (config.paused) revert MarketPaused(symbol);
        if (leverageBps < MIN_LEVERAGE_BPS || leverageBps > config.maxLeverageBps) {
            revert InvalidLeverage(leverageBps);
        }
        notional = marginAtoms * leverageBps / BPS;
        if (marginAtoms == 0 || notional == 0) revert InvalidAmount();
        uint256 openInterest = market.openInterestAtoms + notional;
        if (openInterest > config.openInterestCapAtoms) {
            revert OpenInterestCapExceeded(openInterest, config.openInterestCapAtoms);
        }
        maxProfit = Math.mulDiv(notional, config.maxProfitBps, BPS, Math.Rounding.Ceil);
        uint256 free = freeLiquidity();
        if (maxProfit > free) revert InsufficientLiquidity(free, maxProfit);
        if (isLiquidatableAt(marginAtoms, notional, 1, config.maintenanceBps, side, 1)) revert LiquidatableAtOpen();
        fee = _fee(notional, config.takerFeeBps);
    }

    function _emitOpened(uint256 positionId, uint256 fee) private {
        Position storage position = _positions[positionId];
        emit PositionOpened(
            positionId,
            position.owner,
            position.delegate,
            position.symbol,
            position.side,
            position.margin,
            position.notional,
            position.entryPriceE8,
            fee,
            position.maxProfit,
            liquidationPrice(positionId)
        );
    }

    function _settle(uint256 positionId, Position storage position, uint256 markE8, bool liquidated)
        private
        returns (uint256 payout)
    {
        uint256 margin = position.margin;
        payout = payoutAt(positionId, markE8);
        position.status = liquidated ? Status.Liquidated : Status.Closed;
        position.payout = payout.toUint128();
        _markets[position.symbol].openInterestAtoms -= position.notional;
        lockedProfit -= position.maxProfit;
        totalMargin -= margin;
        lpBalance = lpBalance + margin - payout;
        if (payout > 0) usdc.safeTransfer(position.owner, payout);
        emit PositionClosed(
            positionId,
            position.owner,
            msg.sender,
            liquidated,
            markE8,
            pnl(positionId, markE8),
            _fee(position.notional, position.takerFeeBps),
            payout
        );
    }

    function _isLiquidatable(Position storage position, uint256 priceE8) private view returns (bool) {
        return isLiquidatableAt(
            position.margin, position.notional, position.entryPriceE8, position.maintenanceBps, position.side, priceE8
        );
    }

    function _openPosition(uint256 positionId) private view returns (Position storage position) {
        position = _positions[positionId];
        if (position.status != Status.Open) revert PositionNotOpen(positionId);
    }

    function _mark(bytes32 symbol) private view returns (uint256 markE8) {
        (markE8,) = relay.latest(symbol, _markets[symbol].config.maxPriceAgeSeconds);
    }

    function _fee(uint256 notional, uint256 feeBps) private pure returns (uint256) {
        return Math.mulDiv(notional, feeBps, BPS, Math.Rounding.Ceil);
    }
}
