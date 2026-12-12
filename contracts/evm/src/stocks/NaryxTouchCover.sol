// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Ownable} from "openzeppelin-contracts/access/Ownable.sol";
import {Ownable2Step} from "openzeppelin-contracts/access/Ownable2Step.sol";
import {IERC20} from "openzeppelin-contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "openzeppelin-contracts/token/ERC20/utils/SafeERC20.sol";
import {ECDSA} from "openzeppelin-contracts/utils/cryptography/ECDSA.sol";
import {EIP712} from "openzeppelin-contracts/utils/cryptography/EIP712.sol";
import {Math} from "openzeppelin-contracts/utils/math/Math.sol";
import {ReentrancyGuard} from "openzeppelin-contracts/utils/ReentrancyGuard.sol";
import {IUnderwriter} from "./IUnderwriter.sol";
import {NaryxPriceRelay} from "./NaryxPriceRelay.sol";
import {StocksChain} from "./StocksChain.sol";

/// @notice Covers that pay a fixed USDC amount if a symbol's relay price touches a level inside an hour-aligned
/// window. Purchases need a quote signed by the configured quoter. The underwriter receives the premium and locks
/// the full payout at purchase. A purchase reverts once relay posts inside the window already reach the level, so a
/// cover is never sold on a touch that has happened. A window resolves from relay hourly extremes over
/// [startHour, endHour) once the resolution grace has passed; a window with no posts is void and refunds the premium.
contract NaryxTouchCover is Ownable2Step, EIP712, ReentrancyGuard {
    using SafeERC20 for IERC20;

    bytes32 public constant QUOTE_TYPEHASH = keccak256(
        "CoverQuote(address buyer,bytes32 symbol,uint64 startHour,uint64 endHour,uint8 direction,uint64 levelE8,uint128 payoutAtoms,uint128 premiumAtoms,uint64 expiry,uint256 nonce)"
    );
    uint256 public constant HOUR = 3600;
    uint256 public constant MAX_WINDOW_HOURS = 24;
    uint256 public constant MAX_RESOLUTION_GRACE_SECONDS = 1 days;
    uint256 public constant MAX_COVERS_PAGE = 100;

    enum Direction {
        Down,
        Up
    }

    enum Outcome {
        Pending,
        Touched,
        NotTouched,
        Void
    }

    struct Quote {
        address buyer;
        bytes32 symbol;
        uint64 startHour;
        uint64 endHour;
        Direction direction;
        uint64 levelE8;
        uint128 payoutAtoms;
        uint128 premiumAtoms;
        uint64 expiry;
        uint256 nonce;
    }

    struct Window {
        bytes32 symbol;
        uint64 startHour;
        uint64 endHour;
        Direction direction;
        uint64 levelE8;
        Outcome outcome;
        bool exists;
    }

    struct Cover {
        bytes32 windowId;
        address owner;
        IUnderwriter underwriter;
        uint128 payoutAtoms;
        uint128 premiumAtoms;
        bool claimed;
    }

    IERC20 public immutable usdc;
    NaryxPriceRelay public immutable relay;
    address public quoter;
    IUnderwriter public defaultUnderwriter;
    uint32 public resolutionGraceSeconds;
    uint256 public nextCoverId = 1;

    mapping(bytes32 symbol => IUnderwriter) public symbolUnderwriter;
    mapping(bytes32 windowId => Window) private _windows;
    mapping(uint256 coverId => Cover) private _covers;
    mapping(address buyer => mapping(uint256 nonce => bool)) public nonceUsed;
    mapping(address owner => uint256[]) private _coversByOwner;

    error InvalidAddress();
    error InvalidConfiguration();
    error InvalidQuote();
    error QuoteExpired(uint256 expiry);
    error NonceUsed(address buyer, uint256 nonce);
    error InvalidSigner(address signer);
    error InvalidWindow();
    error WindowEnded(uint256 endHour);
    error AlreadyTouched(bytes32 windowId);
    error NoUnderwriter(bytes32 symbol);
    error UnknownWindow(bytes32 windowId);
    error AlreadyResolved(bytes32 windowId);
    error TooEarly(uint256 resolvableAt);
    error UnknownCover(uint256 coverId);
    error NotResolved(bytes32 windowId);
    error AlreadyClaimed(uint256 coverId);
    error SettlementMismatch(uint256 expected, uint256 received);

    event QuoterChanged(address indexed previousQuoter, address indexed newQuoter);
    event DefaultUnderwriterSet(address indexed underwriter);
    event SymbolUnderwriterSet(bytes32 indexed symbol, address indexed underwriter);
    event ResolutionGraceSet(uint256 graceSeconds);
    event WindowCreated(
        bytes32 indexed windowId,
        bytes32 indexed symbol,
        uint256 startHour,
        uint256 endHour,
        Direction direction,
        uint256 levelE8
    );
    event CoverPurchased(
        uint256 indexed coverId,
        bytes32 indexed windowId,
        address indexed owner,
        address payer,
        address underwriter,
        uint256 payoutAtoms,
        uint256 premiumAtoms,
        uint256 nonce
    );
    event WindowResolved(bytes32 indexed windowId, Outcome outcome, uint256 lowE8, uint256 highE8, uint256 posts);
    event CoverClaimed(uint256 indexed coverId, address indexed owner, Outcome outcome, uint256 amount);

    constructor(address owner_, IERC20 usdc_, NaryxPriceRelay relay_, address quoter_, uint32 resolutionGraceSeconds_)
        Ownable(owner_)
        EIP712("NaryxTouchCover", "1")
    {
        StocksChain.requireSupported();
        if (address(usdc_) == address(0) || address(relay_) == address(0) || quoter_ == address(0)) {
            revert InvalidAddress();
        }
        usdc = usdc_;
        relay = relay_;
        quoter = quoter_;
        emit QuoterChanged(address(0), quoter_);
        _setResolutionGrace(resolutionGraceSeconds_);
    }

    function setQuoter(address newQuoter) external onlyOwner {
        if (newQuoter == address(0)) revert InvalidAddress();
        emit QuoterChanged(quoter, newQuoter);
        quoter = newQuoter;
    }

    function setDefaultUnderwriter(IUnderwriter underwriter) external onlyOwner {
        defaultUnderwriter = underwriter;
        emit DefaultUnderwriterSet(address(underwriter));
    }

    function setSymbolUnderwriter(bytes32 symbol, IUnderwriter underwriter) external onlyOwner {
        symbolUnderwriter[symbol] = underwriter;
        emit SymbolUnderwriterSet(symbol, address(underwriter));
    }

    function setResolutionGrace(uint32 graceSeconds) external onlyOwner {
        _setResolutionGrace(graceSeconds);
    }

    /// @notice Buys the quoted cover for `quote.buyer`; msg.sender pays the premium.
    function purchase(Quote calldata quote, bytes calldata signature)
        external
        nonReentrant
        returns (uint256 coverId, bytes32 windowId)
    {
        if (quote.buyer == address(0) || quote.levelE8 == 0 || quote.premiumAtoms >= quote.payoutAtoms) {
            revert InvalidQuote();
        }
        if (block.timestamp > quote.expiry) revert QuoteExpired(quote.expiry);
        _checkWindow(quote.startHour, quote.endHour);
        if (block.timestamp >= quote.endHour) revert WindowEnded(quote.endHour);
        if (nonceUsed[quote.buyer][quote.nonce]) revert NonceUsed(quote.buyer, quote.nonce);
        address signer = ECDSA.recover(quoteDigest(quote), signature);
        if (signer != quoter) revert InvalidSigner(signer);
        nonceUsed[quote.buyer][quote.nonce] = true;

        IUnderwriter underwriter = underwriterFor(quote.symbol);
        if (address(underwriter) == address(0)) revert NoUnderwriter(quote.symbol);

        windowId = _ensureWindow(quote);
        if (touchedSoFar(quote.symbol, quote.startHour, quote.endHour, quote.direction, quote.levelE8)) {
            revert AlreadyTouched(windowId);
        }
        coverId = nextCoverId++;
        _covers[coverId] = Cover({
            windowId: windowId,
            owner: quote.buyer,
            underwriter: underwriter,
            payoutAtoms: quote.payoutAtoms,
            premiumAtoms: quote.premiumAtoms,
            claimed: false
        });
        _coversByOwner[quote.buyer].push(coverId);

        usdc.safeTransferFrom(msg.sender, address(underwriter), quote.premiumAtoms);
        underwriter.underwrite(coverId, quote.premiumAtoms, quote.payoutAtoms - quote.premiumAtoms);
        emit CoverPurchased(
            coverId,
            windowId,
            quote.buyer,
            msg.sender,
            address(underwriter),
            quote.payoutAtoms,
            quote.premiumAtoms,
            quote.nonce
        );
    }

    function resolve(bytes32 windowId) external returns (Outcome outcome) {
        Window storage window = _windows[windowId];
        if (!window.exists) revert UnknownWindow(windowId);
        if (window.outcome != Outcome.Pending) revert AlreadyResolved(windowId);
        uint256 resolvableAt = uint256(window.endHour) + resolutionGraceSeconds;
        if (block.timestamp < resolvableAt) revert TooEarly(resolvableAt);

        (uint256 lowE8, uint256 highE8, uint256 posts) = relay.extremes(window.symbol, window.startHour, window.endHour);
        if (posts == 0) {
            outcome = Outcome.Void;
        } else if (window.direction == Direction.Down ? lowE8 <= window.levelE8 : highE8 >= window.levelE8) {
            outcome = Outcome.Touched;
        } else {
            outcome = Outcome.NotTouched;
        }
        window.outcome = outcome;
        emit WindowResolved(windowId, outcome, lowE8, highE8, posts);
    }

    function claim(uint256 coverId) external nonReentrant returns (uint256 amount) {
        Cover storage cover = _covers[coverId];
        if (cover.owner == address(0)) revert UnknownCover(coverId);
        if (cover.claimed) revert AlreadyClaimed(coverId);
        Outcome outcome = _windows[cover.windowId].outcome;
        if (outcome == Outcome.Pending) revert NotResolved(cover.windowId);
        amount = _claimAmount(cover, outcome);
        cover.claimed = true;

        uint256 before = usdc.balanceOf(address(this));
        cover.underwriter.settle(coverId, amount);
        uint256 received = usdc.balanceOf(address(this)) - before;
        if (received != amount) revert SettlementMismatch(amount, received);
        if (amount > 0) usdc.safeTransfer(cover.owner, amount);
        emit CoverClaimed(coverId, cover.owner, outcome, amount);
    }

    /// @notice Whether relay posts already recorded inside the window reach the level. Covers every hour bucket a
    /// post could have landed in by now, including the next one, since the relay accepts publish times up to its
    /// future skew ahead.
    function touchedSoFar(bytes32 symbol, uint256 startHour, uint256 endHour, Direction direction, uint256 levelE8)
        public
        view
        returns (bool)
    {
        uint256 reachable = (block.timestamp + relay.MAX_FUTURE_SKEW_SECONDS()) / HOUR * HOUR + HOUR;
        uint256 toHour = Math.min(endHour, reachable);
        if (toHour <= startHour) return false;
        (uint256 lowE8, uint256 highE8, uint256 posts) = relay.extremes(symbol, startHour, toHour);
        if (posts == 0) return false;
        return direction == Direction.Down ? lowE8 <= levelE8 : highE8 >= levelE8;
    }

    function underwriterFor(bytes32 symbol) public view returns (IUnderwriter) {
        IUnderwriter underwriter = symbolUnderwriter[symbol];
        return address(underwriter) == address(0) ? defaultUnderwriter : underwriter;
    }

    function quoteDigest(Quote calldata quote) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(
                    QUOTE_TYPEHASH,
                    quote.buyer,
                    quote.symbol,
                    quote.startHour,
                    quote.endHour,
                    uint8(quote.direction),
                    quote.levelE8,
                    quote.payoutAtoms,
                    quote.premiumAtoms,
                    quote.expiry,
                    quote.nonce
                )
            )
        );
    }

    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    function windowIdOf(bytes32 symbol, uint64 startHour, uint64 endHour, Direction direction, uint64 levelE8)
        public
        pure
        returns (bytes32)
    {
        return keccak256(abi.encode(symbol, startHour, endHour, direction, levelE8));
    }

    function getWindow(bytes32 windowId) external view returns (Window memory) {
        return _windows[windowId];
    }

    function getCover(uint256 coverId) external view returns (Cover memory) {
        return _covers[coverId];
    }

    /// @notice What `claim` would pay now; zero while the window is unresolved or the cover already claimed.
    function claimable(uint256 coverId) external view returns (uint256) {
        Cover storage cover = _covers[coverId];
        Outcome outcome = _windows[cover.windowId].outcome;
        if (cover.owner == address(0) || cover.claimed || outcome == Outcome.Pending) return 0;
        return _claimAmount(cover, outcome);
    }

    function coverCount(address owner_) external view returns (uint256) {
        return _coversByOwner[owner_].length;
    }

    function coversOf(address owner_, uint256 offset, uint256 limit) external view returns (uint256[] memory ids) {
        uint256[] storage all = _coversByOwner[owner_];
        if (limit > MAX_COVERS_PAGE) limit = MAX_COVERS_PAGE;
        if (offset >= all.length) return new uint256[](0);
        uint256 count = Math.min(limit, all.length - offset);
        ids = new uint256[](count);
        for (uint256 i; i < count; ++i) {
            ids[i] = all[offset + i];
        }
    }

    function _ensureWindow(Quote calldata quote) private returns (bytes32 windowId) {
        windowId = windowIdOf(quote.symbol, quote.startHour, quote.endHour, quote.direction, quote.levelE8);
        if (_windows[windowId].exists) return windowId;
        _windows[windowId] = Window({
            symbol: quote.symbol,
            startHour: quote.startHour,
            endHour: quote.endHour,
            direction: quote.direction,
            levelE8: quote.levelE8,
            outcome: Outcome.Pending,
            exists: true
        });
        emit WindowCreated(windowId, quote.symbol, quote.startHour, quote.endHour, quote.direction, quote.levelE8);
    }

    function _claimAmount(Cover storage cover, Outcome outcome) private view returns (uint256) {
        if (outcome == Outcome.Touched) return cover.payoutAtoms;
        if (outcome == Outcome.Void) return cover.premiumAtoms;
        return 0;
    }

    function _checkWindow(uint256 startHour, uint256 endHour) private pure {
        if (
            startHour % HOUR != 0 || endHour % HOUR != 0 || endHour <= startHour
                || endHour - startHour > MAX_WINDOW_HOURS * HOUR
        ) revert InvalidWindow();
    }

    function _setResolutionGrace(uint32 graceSeconds) private {
        if (graceSeconds > MAX_RESOLUTION_GRACE_SECONDS) revert InvalidConfiguration();
        resolutionGraceSeconds = graceSeconds;
        emit ResolutionGraceSet(graceSeconds);
    }
}
