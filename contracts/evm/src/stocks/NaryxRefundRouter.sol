// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {IERC20} from "openzeppelin-contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "openzeppelin-contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "openzeppelin-contracts/utils/ReentrancyGuard.sol";
import {NaryxIsolatedPerp} from "./NaryxIsolatedPerp.sol";
import {NaryxTouchCover} from "./NaryxTouchCover.sol";
import {StocksChain} from "./StocksChain.sol";

/// @notice Opens an isolated perp position together with a touch cover on its liquidation side, or adds such a
/// cover to an existing position. This contract enforces, in the same transaction: the cover level is cleared by
/// the position's liquidation (I2, via NaryxIsolatedPerp.liquidationClearsLevel), the cover window has not ended,
/// and the caller's USDC balance falls by at most the stated bound (I1).
contract NaryxRefundRouter is ReentrancyGuard {
    using SafeERC20 for IERC20;

    IERC20 public immutable usdc;
    NaryxIsolatedPerp public immutable perp;
    NaryxTouchCover public immutable cover;

    mapping(uint256 positionId => uint256[]) private _coversOfPosition;

    error InvalidAddress();
    error QuoteMismatch();
    error WindowEnded(uint256 endHour);
    error LevelNotCleared(uint256 levelE8, uint256 liquidationPriceE8);
    error MaxLossExceeded(uint256 debitAtoms, uint256 maxLossAtoms);
    error NotPositionOwner(uint256 positionId);

    event RefundedOpen(
        uint256 indexed positionId,
        uint256 indexed coverId,
        address indexed owner,
        bytes32 symbol,
        NaryxIsolatedPerp.Side side,
        uint256 levelE8,
        uint256 liquidationPriceE8,
        uint256 debitAtoms
    );
    event PositionProtected(
        uint256 indexed positionId,
        uint256 indexed coverId,
        address indexed owner,
        uint256 levelE8,
        uint256 liquidationPriceE8,
        uint256 debitAtoms
    );

    constructor(IERC20 usdc_, NaryxIsolatedPerp perp_, NaryxTouchCover cover_) {
        StocksChain.requireSupported();
        if (address(usdc_) == address(0) || address(perp_) == address(0) || address(cover_) == address(0)) {
            revert InvalidAddress();
        }
        if (address(perp_.usdc()) != address(usdc_) || address(cover_.usdc()) != address(usdc_)) {
            revert InvalidAddress();
        }
        usdc = usdc_;
        perp = perp_;
        cover = cover_;
    }

    function openRefunded(
        bytes32 symbol,
        NaryxIsolatedPerp.Side side,
        uint256 marginAtoms,
        uint256 leverageBps,
        NaryxTouchCover.Quote calldata quote,
        bytes calldata signature,
        uint256 maxLossAtoms
    ) external nonReentrant returns (uint256 positionId, uint256 coverId) {
        _checkQuote(quote, symbol, side);
        uint256 balanceBefore = usdc.balanceOf(msg.sender);
        positionId = _openFor(symbol, side, marginAtoms, leverageBps, quote.premiumAtoms);
        uint256 liquidationPriceE8 = _requireClears(positionId, quote.levelE8);
        coverId = _buyCover(positionId, quote, signature);
        _finishOpen(positionId, coverId, quote.levelE8, liquidationPriceE8, balanceBefore, maxLossAtoms);
    }

    function protectPosition(uint256 positionId, NaryxTouchCover.Quote calldata quote, bytes calldata signature)
        external
        nonReentrant
        returns (uint256 coverId)
    {
        NaryxIsolatedPerp.Position memory position = perp.getPosition(positionId);
        if (position.status != NaryxIsolatedPerp.Status.Open || position.owner != msg.sender) {
            revert NotPositionOwner(positionId);
        }
        _checkQuote(quote, position.symbol, position.side);
        uint256 balanceBefore = usdc.balanceOf(msg.sender);

        uint256 liquidationPriceE8 = _requireClears(positionId, quote.levelE8);
        usdc.safeTransferFrom(msg.sender, address(this), quote.premiumAtoms);
        coverId = _buyCover(positionId, quote, signature);

        uint256 debit = _debit(balanceBefore);
        if (debit > quote.premiumAtoms) revert MaxLossExceeded(debit, quote.premiumAtoms);
        emit PositionProtected(positionId, coverId, msg.sender, quote.levelE8, liquidationPriceE8, debit);
    }

    function coversOfPosition(uint256 positionId) external view returns (uint256[] memory) {
        return _coversOfPosition[positionId];
    }

    /// @notice The cover side a position needs: Down for longs, Up for shorts.
    function coverDirection(NaryxIsolatedPerp.Side side) public pure returns (NaryxTouchCover.Direction) {
        return side == NaryxIsolatedPerp.Side.Long ? NaryxTouchCover.Direction.Down : NaryxTouchCover.Direction.Up;
    }

    function _checkQuote(NaryxTouchCover.Quote calldata quote, bytes32 symbol, NaryxIsolatedPerp.Side side)
        private
        view
    {
        if (quote.buyer != msg.sender || quote.symbol != symbol || quote.direction != coverDirection(side)) {
            revert QuoteMismatch();
        }
        if (quote.endHour <= block.timestamp) revert WindowEnded(quote.endHour);
    }

    function _openFor(
        bytes32 symbol,
        NaryxIsolatedPerp.Side side,
        uint256 marginAtoms,
        uint256 leverageBps,
        uint256 premiumAtoms
    ) private returns (uint256 positionId) {
        uint256 perpCost = marginAtoms + perp.openFee(symbol, marginAtoms, leverageBps);
        usdc.safeTransferFrom(msg.sender, address(this), perpCost + premiumAtoms);
        usdc.forceApprove(address(perp), perpCost);
        positionId = perp.open(symbol, side, marginAtoms, leverageBps, msg.sender, address(this));
    }

    function _finishOpen(
        uint256 positionId,
        uint256 coverId,
        uint256 levelE8,
        uint256 liquidationPriceE8,
        uint256 balanceBefore,
        uint256 maxLossAtoms
    ) private {
        uint256 debit = _debit(balanceBefore);
        if (debit > maxLossAtoms) revert MaxLossExceeded(debit, maxLossAtoms);
        NaryxIsolatedPerp.Position memory position = perp.getPosition(positionId);
        emit RefundedOpen(
            positionId, coverId, msg.sender, position.symbol, position.side, levelE8, liquidationPriceE8, debit
        );
    }

    function _requireClears(uint256 positionId, uint256 levelE8) private view returns (uint256 liquidationPriceE8) {
        NaryxIsolatedPerp.Position memory position = perp.getPosition(positionId);
        liquidationPriceE8 = perp.liquidationPrice(positionId);
        if (!perp.liquidationClearsLevel(
                position.margin,
                position.notional,
                position.entryPriceE8,
                position.maintenanceBps,
                position.side,
                levelE8
            )) revert LevelNotCleared(levelE8, liquidationPriceE8);
    }

    function _buyCover(uint256 positionId, NaryxTouchCover.Quote calldata quote, bytes calldata signature)
        private
        returns (uint256 coverId)
    {
        usdc.forceApprove(address(cover), quote.premiumAtoms);
        (coverId,) = cover.purchase(quote, signature);
        _coversOfPosition[positionId].push(coverId);
    }

    function _debit(uint256 balanceBefore) private view returns (uint256) {
        uint256 balanceAfter = usdc.balanceOf(msg.sender);
        return balanceBefore > balanceAfter ? balanceBefore - balanceAfter : 0;
    }
}
