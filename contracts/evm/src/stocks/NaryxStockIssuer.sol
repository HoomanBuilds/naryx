// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Ownable} from "openzeppelin-contracts/access/Ownable.sol";
import {Ownable2Step} from "openzeppelin-contracts/access/Ownable2Step.sol";
import {IERC20} from "openzeppelin-contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "openzeppelin-contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "openzeppelin-contracts/utils/math/Math.sol";
import {ReentrancyGuard} from "openzeppelin-contracts/utils/ReentrancyGuard.sol";
import {NaryxPriceRelay} from "./NaryxPriceRelay.sol";
import {NaryxStockToken} from "./NaryxStockToken.sol";
import {StocksChain} from "./StocksChain.sol";

/// @notice Issues one test stock token per symbol against 6-decimal USDC at the relay mark plus a spread. Each
/// symbol keeps its own USDC reserve, and every buy leaves that reserve at or above the outstanding supply valued
/// at the current mark, rounded up (I4). Price moves can still outrun a reserve; anyone may top it up, and the owner
/// may withdraw only the excess over that requirement.
contract NaryxStockIssuer is Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public constant MAX_SPREAD_BPS = 1000;
    uint256 public constant MAX_LISTINGS = 64;
    uint256 private constant BPS = 10_000;
    /// tokens (1e18) * priceE8 (1e8) / VALUE_SCALE = USDC atoms (1e6).
    uint256 private constant VALUE_SCALE = 1e20;

    struct Listing {
        NaryxStockToken token;
        bool sessionOpen;
        uint256 walletCapAtoms;
        uint256 notionalCapAtoms;
        uint256 reserveAtoms;
    }

    IERC20 public immutable usdc;
    NaryxPriceRelay public immutable relay;
    address public sessionAuthority;
    uint16 public sessionSpreadBps;
    uint16 public offHoursSpreadBps;
    uint32 public maxPriceAgeSeconds;

    mapping(bytes32 symbol => Listing) private _listings;
    bytes32[] private _symbols;
    mapping(bytes32 symbol => mapping(address wallet => uint256)) public netBoughtAtoms;

    error UnauthorizedCaller();
    error InvalidAddress();
    error InvalidConfiguration();
    error InvalidSymbol(bytes32 symbol);
    error AlreadyListed(bytes32 symbol);
    error NotListed(bytes32 symbol);
    error TooManyListings();
    error ZeroAmount();
    error Slippage(uint256 received, uint256 minimum);
    error WalletCapExceeded(uint256 netBoughtAtoms, uint256 capAtoms);
    error NotionalCapExceeded(uint256 notionalAtoms, uint256 capAtoms);
    error Undercollateralized(uint256 reserveAtoms, uint256 requiredAtoms);
    error InsufficientReserve(uint256 reserveAtoms, uint256 amount);
    error ExceedsExcess(uint256 excessAtoms, uint256 amount);

    event Listed(bytes32 indexed symbol, address token, uint256 walletCapAtoms, uint256 notionalCapAtoms);
    event CapsSet(bytes32 indexed symbol, uint256 walletCapAtoms, uint256 notionalCapAtoms);
    event SpreadsSet(uint256 sessionSpreadBps, uint256 offHoursSpreadBps);
    event MaxPriceAgeSet(uint256 maxPriceAgeSeconds);
    event SessionAuthorityChanged(address indexed previousAuthority, address indexed newAuthority);
    event SessionSet(bytes32 indexed symbol, bool open);
    event Bought(
        bytes32 indexed symbol,
        address indexed buyer,
        address recipient,
        uint256 usdcIn,
        uint256 tokensOut,
        uint256 markE8,
        uint256 spreadBps
    );
    event Sold(
        bytes32 indexed symbol,
        address indexed seller,
        address recipient,
        uint256 tokensIn,
        uint256 usdcOut,
        uint256 markE8,
        uint256 spreadBps
    );
    event ReserveFunded(bytes32 indexed symbol, address indexed funder, uint256 amount);
    event ExcessWithdrawn(bytes32 indexed symbol, address indexed to, uint256 amount);

    constructor(
        address owner_,
        IERC20 usdc_,
        NaryxPriceRelay relay_,
        address sessionAuthority_,
        uint16 sessionSpreadBps_,
        uint16 offHoursSpreadBps_,
        uint32 maxPriceAgeSeconds_
    ) Ownable(owner_) {
        StocksChain.requireSupported();
        if (address(usdc_) == address(0) || address(relay_) == address(0) || sessionAuthority_ == address(0)) {
            revert InvalidAddress();
        }
        usdc = usdc_;
        relay = relay_;
        sessionAuthority = sessionAuthority_;
        _setSpreads(sessionSpreadBps_, offHoursSpreadBps_);
        _setMaxPriceAge(maxPriceAgeSeconds_);
    }

    function list(bytes32 symbol, uint256 walletCapAtoms, uint256 notionalCapAtoms)
        external
        onlyOwner
        returns (NaryxStockToken token)
    {
        if (address(_listings[symbol].token) != address(0)) revert AlreadyListed(symbol);
        if (_symbols.length >= MAX_LISTINGS) revert TooManyListings();
        string memory ticker = _tickerString(symbol);
        token = new NaryxStockToken(string.concat(ticker, " Naryx test stock"), string.concat(ticker, "t"), symbol);
        _listings[symbol].token = token;
        _listings[symbol].walletCapAtoms = walletCapAtoms;
        _listings[symbol].notionalCapAtoms = notionalCapAtoms;
        _symbols.push(symbol);
        emit Listed(symbol, address(token), walletCapAtoms, notionalCapAtoms);
    }

    function setCaps(bytes32 symbol, uint256 walletCapAtoms, uint256 notionalCapAtoms) external onlyOwner {
        Listing storage listing = _listing(symbol);
        listing.walletCapAtoms = walletCapAtoms;
        listing.notionalCapAtoms = notionalCapAtoms;
        emit CapsSet(symbol, walletCapAtoms, notionalCapAtoms);
    }

    function setSpreads(uint16 sessionSpreadBps_, uint16 offHoursSpreadBps_) external onlyOwner {
        _setSpreads(sessionSpreadBps_, offHoursSpreadBps_);
    }

    function setMaxPriceAge(uint32 maxPriceAgeSeconds_) external onlyOwner {
        _setMaxPriceAge(maxPriceAgeSeconds_);
    }

    function setSessionAuthority(address newAuthority) external onlyOwner {
        if (newAuthority == address(0)) revert InvalidAddress();
        emit SessionAuthorityChanged(sessionAuthority, newAuthority);
        sessionAuthority = newAuthority;
    }

    function setSessionOpen(bytes32 symbol, bool open) external {
        if (msg.sender != sessionAuthority) revert UnauthorizedCaller();
        _listing(symbol).sessionOpen = open;
        emit SessionSet(symbol, open);
    }

    function buy(bytes32 symbol, uint256 usdcIn, uint256 minTokensOut, address recipient)
        external
        nonReentrant
        returns (uint256 tokensOut)
    {
        Listing storage listing = _listing(symbol);
        if (recipient == address(0)) revert InvalidAddress();
        uint256 markE8;
        uint256 spreadBps;
        (tokensOut, markE8, spreadBps) = quoteBuy(symbol, usdcIn);
        if (tokensOut == 0) revert ZeroAmount();
        if (tokensOut < minTokensOut) revert Slippage(tokensOut, minTokensOut);

        uint256 netBought = netBoughtAtoms[symbol][msg.sender] + usdcIn;
        if (netBought > listing.walletCapAtoms) revert WalletCapExceeded(netBought, listing.walletCapAtoms);
        netBoughtAtoms[symbol][msg.sender] = netBought;

        usdc.safeTransferFrom(msg.sender, address(this), usdcIn);
        listing.reserveAtoms += usdcIn;
        listing.token.mint(recipient, tokensOut);

        uint256 required = _valueUp(listing.token.totalSupply(), markE8);
        if (required > listing.notionalCapAtoms) revert NotionalCapExceeded(required, listing.notionalCapAtoms);
        if (listing.reserveAtoms < required) revert Undercollateralized(listing.reserveAtoms, required);
        emit Bought(symbol, msg.sender, recipient, usdcIn, tokensOut, markE8, spreadBps);
    }

    function sell(bytes32 symbol, uint256 tokensIn, uint256 minUsdcOut, address recipient)
        external
        nonReentrant
        returns (uint256 usdcOut)
    {
        Listing storage listing = _listing(symbol);
        if (recipient == address(0)) revert InvalidAddress();
        uint256 markE8;
        uint256 spreadBps;
        (usdcOut, markE8, spreadBps) = quoteSell(symbol, tokensIn);
        if (usdcOut == 0) revert ZeroAmount();
        if (usdcOut < minUsdcOut) revert Slippage(usdcOut, minUsdcOut);
        if (listing.reserveAtoms < usdcOut) revert InsufficientReserve(listing.reserveAtoms, usdcOut);

        listing.token.burn(msg.sender, tokensIn);
        listing.reserveAtoms -= usdcOut;
        uint256 netBought = netBoughtAtoms[symbol][msg.sender];
        netBoughtAtoms[symbol][msg.sender] = netBought > usdcOut ? netBought - usdcOut : 0;
        usdc.safeTransfer(recipient, usdcOut);
        emit Sold(symbol, msg.sender, recipient, tokensIn, usdcOut, markE8, spreadBps);
    }

    function fundReserve(bytes32 symbol, uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        Listing storage listing = _listing(symbol);
        usdc.safeTransferFrom(msg.sender, address(this), amount);
        listing.reserveAtoms += amount;
        emit ReserveFunded(symbol, msg.sender, amount);
    }

    function withdrawExcess(bytes32 symbol, uint256 amount, address to) external onlyOwner nonReentrant {
        if (to == address(0)) revert InvalidAddress();
        uint256 excess = excessReserve(symbol);
        if (amount == 0 || amount > excess) revert ExceedsExcess(excess, amount);
        _listings[symbol].reserveAtoms -= amount;
        usdc.safeTransfer(to, amount);
        emit ExcessWithdrawn(symbol, to, amount);
    }

    function quoteBuy(bytes32 symbol, uint256 usdcIn)
        public
        view
        returns (uint256 tokensOut, uint256 markE8, uint256 spreadBps)
    {
        _listing(symbol);
        if (usdcIn == 0) revert ZeroAmount();
        markE8 = _mark(symbol);
        spreadBps = currentSpreadBps(symbol);
        tokensOut = Math.mulDiv(usdcIn, VALUE_SCALE * BPS, markE8 * (BPS + spreadBps));
    }

    function quoteSell(bytes32 symbol, uint256 tokensIn)
        public
        view
        returns (uint256 usdcOut, uint256 markE8, uint256 spreadBps)
    {
        _listing(symbol);
        if (tokensIn == 0) revert ZeroAmount();
        markE8 = _mark(symbol);
        spreadBps = currentSpreadBps(symbol);
        usdcOut = Math.mulDiv(tokensIn, markE8 * (BPS - spreadBps), VALUE_SCALE * BPS);
    }

    function currentSpreadBps(bytes32 symbol) public view returns (uint256) {
        return _listings[symbol].sessionOpen && !isWeekend(block.timestamp) ? sessionSpreadBps : offHoursSpreadBps;
    }

    /// @notice True on UTC Saturday and Sunday. 1970-01-01 was a Thursday.
    function isWeekend(uint256 timestamp) public pure returns (bool) {
        uint256 dayOfWeek = (timestamp / 1 days + 4) % 7;
        return dayOfWeek == 0 || dayOfWeek == 6;
    }

    /// @notice Outstanding supply valued at the fresh mark, rounded up: the reserve I4 requires.
    function requiredReserve(bytes32 symbol) public view returns (uint256) {
        return _valueUp(_listing(symbol).token.totalSupply(), _mark(symbol));
    }

    function excessReserve(bytes32 symbol) public view returns (uint256) {
        uint256 reserve = _listing(symbol).reserveAtoms;
        uint256 required = requiredReserve(symbol);
        return reserve > required ? reserve - required : 0;
    }

    function listing(bytes32 symbol) external view returns (Listing memory) {
        return _listings[symbol];
    }

    function tokenOf(bytes32 symbol) external view returns (NaryxStockToken) {
        return _listings[symbol].token;
    }

    function symbols() external view returns (bytes32[] memory) {
        return _symbols;
    }

    function _listing(bytes32 symbol) private view returns (Listing storage listing_) {
        listing_ = _listings[symbol];
        if (address(listing_.token) == address(0)) revert NotListed(symbol);
    }

    function _mark(bytes32 symbol) private view returns (uint256 markE8) {
        (markE8,) = relay.latest(symbol, maxPriceAgeSeconds);
    }

    function _valueUp(uint256 tokens, uint256 markE8) private pure returns (uint256) {
        return Math.mulDiv(tokens, markE8, VALUE_SCALE, Math.Rounding.Ceil);
    }

    function _setSpreads(uint16 sessionSpreadBps_, uint16 offHoursSpreadBps_) private {
        if (offHoursSpreadBps_ > MAX_SPREAD_BPS || sessionSpreadBps_ > offHoursSpreadBps_) {
            revert InvalidConfiguration();
        }
        sessionSpreadBps = sessionSpreadBps_;
        offHoursSpreadBps = offHoursSpreadBps_;
        emit SpreadsSet(sessionSpreadBps_, offHoursSpreadBps_);
    }

    function _setMaxPriceAge(uint32 maxPriceAgeSeconds_) private {
        if (maxPriceAgeSeconds_ == 0) revert InvalidConfiguration();
        maxPriceAgeSeconds = maxPriceAgeSeconds_;
        emit MaxPriceAgeSet(maxPriceAgeSeconds_);
    }

    function _tickerString(bytes32 symbol) private pure returns (string memory) {
        uint256 length;
        while (length < 32 && symbol[length] != 0) ++length;
        if (length == 0 || uint256(symbol) << (length * 8) != 0) revert InvalidSymbol(symbol);
        bytes memory out = new bytes(length);
        for (uint256 i; i < length; ++i) {
            out[i] = symbol[i];
        }
        return string(out);
    }
}
