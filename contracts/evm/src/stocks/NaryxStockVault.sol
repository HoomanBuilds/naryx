// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Ownable} from "openzeppelin-contracts/access/Ownable.sol";
import {Ownable2Step} from "openzeppelin-contracts/access/Ownable2Step.sol";
import {IERC20} from "openzeppelin-contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "openzeppelin-contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "openzeppelin-contracts/utils/math/Math.sol";
import {ReentrancyGuard} from "openzeppelin-contracts/utils/ReentrancyGuard.sol";
import {IUnderwriter} from "./IUnderwriter.sol";
import {NaryxIsolatedPerp} from "./NaryxIsolatedPerp.sol";
import {NaryxPriceRelay} from "./NaryxPriceRelay.sol";
import {NaryxStockIssuer} from "./NaryxStockIssuer.sol";
import {StocksChain} from "./StocksChain.sol";

/// @notice Earn vault for one symbol. Holders deposit the symbol's stock token for non-transferable shares at NAV
/// (an empty vault mints 1e6 shares per USD atom). NAV = tokens at the fresh mark (rounded down) + USDC buffer + USDC locked for covers + the hedge's current
/// close value + outstanding margin loans at face. Every share mint, share burn and payout rounds in the vault's
/// favor, so NAV per share never falls through rounding (I6). The vault underwrites touch covers for its symbol out
/// of the buffer, runs a keeper-managed short hedge on the isolated perp, and lends perp margin against pledged
/// shares.
contract NaryxStockVault is IUnderwriter, Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public constant MIN_HEDGE_LEVERAGE_BPS = 10_000;
    uint256 public constant MAX_HEDGE_LEVERAGE_BPS = 50_000;
    uint256 public constant MAX_FUNDING_CAP_BPS = 100;
    uint256 public constant FUNDING_INTERVAL_SECONDS = 1 hours;
    uint256 public constant MAX_LTV_BPS = 9000;
    uint256 private constant BPS = 10_000;
    /// tokens (1e18) * priceE8 (1e8) / VALUE_SCALE = USDC atoms (1e6).
    uint256 private constant VALUE_SCALE = 1e20;
    /// Virtual shares and assets (an ERC4626-style decimals offset of 6). Shares mint against NAV + 1 and
    /// totalShares + 1e6, so a donation to an empty or dust vault mostly accrues to the virtual shares and cannot
    /// round a later depositor down to zero. Claims use NAV / (totalShares + 1e6); the virtual part is unclaimable.
    uint256 public constant VIRTUAL_SHARES = 1e6;
    uint256 public constant VIRTUAL_ASSETS = 1;

    struct Loan {
        address borrower;
        uint256 positionId;
        uint256 pledgedShares;
        uint256 principal;
        bool open;
    }

    struct Nav {
        uint256 tokenValue;
        uint256 buffer;
        uint256 locked;
        uint256 hedgeValue;
        uint256 loans;
        uint256 total;
        uint256 markE8;
    }

    bytes32 public immutable symbol;
    IERC20 public immutable usdc;
    IERC20 public immutable stockToken;
    NaryxPriceRelay public immutable relay;
    NaryxIsolatedPerp public immutable perp;
    address public immutable cover;

    address public keeper;
    uint256 public depositCapAtoms;
    uint256 public hedgeLeverageBps = 10_000;
    uint256 public fundingCapBps = 10;
    uint256 public minFreeBufferBps = 2000;
    uint256 public ltvBps = 8500;
    uint256 public maxPriceAgeSeconds = 300;

    uint256 public totalShares;
    mapping(address holder => uint256) public sharesOf;
    mapping(address holder => uint256) public pledgedOf;
    uint256 public tokensHeld;
    uint256 public bufferAtoms;
    uint256 public lockedAtoms;
    mapping(uint256 coverId => uint256) public lockOf;
    uint256 public hedgePositionId;
    uint256 public lastFundingAt;
    uint256 public loansOutstandingAtoms;
    uint256 public badDebtAtoms;
    uint256 public nextLoanId = 1;
    mapping(uint256 loanId => Loan) private _loans;

    error UnauthorizedCaller();
    error InvalidAddress();
    error InvalidConfiguration();
    error InvalidAmount();
    error Slippage(uint256 received, uint256 minimum);
    error DepositCapExceeded(uint256 navAtoms, uint256 capAtoms);
    error InsufficientShares(uint256 available, uint256 requested);
    error InsufficientLiquidity();
    error InsufficientBuffer(uint256 bufferAtoms, uint256 requiredAtoms);
    error UnderwritingPaused(uint256 freeBufferAtoms, uint256 navAtoms);
    error InvalidLock(uint256 coverId);
    error HedgeOpen();
    error NoHedge();
    error FundingTooLarge(uint256 amount, uint256 capAtoms);
    error FundingTooSoon(uint256 nextAt);
    error LoanNotOpen(uint256 loanId);
    error PositionStillOpen(uint256 positionId);

    event KeeperChanged(address indexed previousKeeper, address indexed newKeeper);
    event ConfigurationSet(
        uint256 depositCapAtoms,
        uint256 hedgeLeverageBps,
        uint256 fundingCapBps,
        uint256 minFreeBufferBps,
        uint256 ltvBps,
        uint256 maxPriceAgeSeconds
    );
    event Deposited(address indexed holder, uint256 tokens, uint256 valueAtoms, uint256 shares);
    event Withdrawn(address indexed holder, uint256 shares, uint256 valueAtoms, uint256 tokensOut, uint256 usdcOut);
    event BufferFunded(address indexed funder, uint256 amount);
    event HedgeOpened(uint256 indexed positionId, uint256 marginAtoms, uint256 notionalAtoms, uint256 feeAtoms);
    event HedgeClosed(uint256 indexed positionId, uint256 payoutAtoms);
    event FundingAccrued(int256 amount, uint256 bufferAtoms);
    event Underwritten(uint256 indexed coverId, uint256 premiumAtoms, uint256 lockedAtoms);
    event CoverSettled(uint256 indexed coverId, uint256 releasedAtoms, uint256 paidAtoms);
    event MarginOpened(
        uint256 indexed loanId,
        address indexed borrower,
        uint256 indexed positionId,
        uint256 pledgedShares,
        uint256 principalAtoms
    );
    event MarginSettled(
        uint256 indexed loanId,
        address indexed borrower,
        uint256 payoutAtoms,
        uint256 profitAtoms,
        uint256 sharesBurned,
        uint256 badDebtAtoms
    );

    constructor(
        address owner_,
        bytes32 symbol_,
        IERC20 usdc_,
        NaryxStockIssuer issuer_,
        NaryxIsolatedPerp perp_,
        address cover_,
        address keeper_,
        uint256 depositCapAtoms_
    ) Ownable(owner_) {
        StocksChain.requireSupported();
        IERC20 token = IERC20(address(issuer_.tokenOf(symbol_)));
        if (
            address(token) == address(0) || address(usdc_) == address(0) || address(perp_.usdc()) != address(usdc_)
                || address(issuer_.usdc()) != address(usdc_) || cover_ == address(0) || keeper_ == address(0)
        ) revert InvalidAddress();
        symbol = symbol_;
        usdc = usdc_;
        stockToken = token;
        relay = perp_.relay();
        perp = perp_;
        cover = cover_;
        keeper = keeper_;
        depositCapAtoms = depositCapAtoms_;
        emit KeeperChanged(address(0), keeper_);
    }

    modifier onlyKeeper() {
        if (msg.sender != keeper) revert UnauthorizedCaller();
        _;
    }

    modifier onlyCover() {
        if (msg.sender != cover) revert UnauthorizedCaller();
        _;
    }

    function setKeeper(address newKeeper) external onlyOwner {
        if (newKeeper == address(0)) revert InvalidAddress();
        emit KeeperChanged(keeper, newKeeper);
        keeper = newKeeper;
    }

    function configure(
        uint256 depositCapAtoms_,
        uint256 hedgeLeverageBps_,
        uint256 fundingCapBps_,
        uint256 minFreeBufferBps_,
        uint256 ltvBps_,
        uint256 maxPriceAgeSeconds_
    ) external onlyOwner {
        if (
            hedgeLeverageBps_ < MIN_HEDGE_LEVERAGE_BPS || hedgeLeverageBps_ > MAX_HEDGE_LEVERAGE_BPS
                || fundingCapBps_ > MAX_FUNDING_CAP_BPS || minFreeBufferBps_ > BPS || ltvBps_ > MAX_LTV_BPS
                || maxPriceAgeSeconds_ == 0
        ) revert InvalidConfiguration();
        depositCapAtoms = depositCapAtoms_;
        hedgeLeverageBps = hedgeLeverageBps_;
        fundingCapBps = fundingCapBps_;
        minFreeBufferBps = minFreeBufferBps_;
        ltvBps = ltvBps_;
        maxPriceAgeSeconds = maxPriceAgeSeconds_;
        emit ConfigurationSet(
            depositCapAtoms_, hedgeLeverageBps_, fundingCapBps_, minFreeBufferBps_, ltvBps_, maxPriceAgeSeconds_
        );
    }

    function deposit(uint256 tokenAmount, uint256 minShares) external nonReentrant returns (uint256 shares) {
        if (tokenAmount == 0) revert InvalidAmount();
        _syncHedge();
        Nav memory current = navBreakdown();
        uint256 value = Math.mulDiv(tokenAmount, current.markE8, VALUE_SCALE);
        shares = Math.mulDiv(value, totalShares + VIRTUAL_SHARES, current.total + VIRTUAL_ASSETS);
        if (shares == 0 || shares < minShares) revert Slippage(shares, minShares);
        if (current.total + value > depositCapAtoms) {
            revert DepositCapExceeded(current.total + value, depositCapAtoms);
        }
        stockToken.safeTransferFrom(msg.sender, address(this), tokenAmount);
        tokensHeld += tokenAmount;
        sharesOf[msg.sender] += shares;
        totalShares += shares;
        emit Deposited(msg.sender, tokenAmount, value, shares);
    }

    function fundBuffer(uint256 amount) external nonReentrant {
        if (amount == 0) revert InvalidAmount();
        usdc.safeTransferFrom(msg.sender, address(this), amount);
        bufferAtoms += amount;
        emit BufferFunded(msg.sender, amount);
    }

    /// @notice Redeems `shares` for their NAV value, rounded down: the holder's pro-rata tokens first, the rest
    /// in buffer USDC, and any buffer shortfall in extra tokens at the mark, rounded down.
    function withdraw(uint256 shares, uint256 minValue)
        external
        nonReentrant
        returns (uint256 tokensOut, uint256 usdcOut)
    {
        uint256 available = sharesOf[msg.sender] - pledgedOf[msg.sender];
        if (shares == 0 || shares > available) revert InsufficientShares(available, shares);
        _syncHedge();
        Nav memory current = navBreakdown();
        uint256 value = Math.mulDiv(shares, current.total, totalShares + VIRTUAL_SHARES);
        (tokensOut, usdcOut) = _withdrawalSplit(shares, value, current.markE8);
        uint256 delivered = Math.mulDiv(tokensOut, current.markE8, VALUE_SCALE) + usdcOut;
        if (delivered < minValue) revert Slippage(delivered, minValue);

        sharesOf[msg.sender] -= shares;
        totalShares -= shares;
        tokensHeld -= tokensOut;
        bufferAtoms -= usdcOut;
        if (tokensOut > 0) stockToken.safeTransfer(msg.sender, tokensOut);
        if (usdcOut > 0) usdc.safeTransfer(msg.sender, usdcOut);
        emit Withdrawn(msg.sender, shares, value, tokensOut, usdcOut);
    }

    function openHedge() external onlyKeeper nonReentrant returns (uint256 positionId) {
        _syncHedge();
        if (hedgePositionId != 0) revert HedgeOpen();
        uint256 notional = Math.mulDiv(tokensHeld, _mark(), VALUE_SCALE);
        uint256 margin = Math.mulDiv(notional, BPS, hedgeLeverageBps, Math.Rounding.Ceil);
        if (margin == 0) revert InvalidAmount();
        uint256 fee = perp.openFee(symbol, margin, hedgeLeverageBps);
        _spendBuffer(margin + fee);
        usdc.forceApprove(address(perp), margin + fee);
        positionId = perp.open(symbol, NaryxIsolatedPerp.Side.Short, margin, hedgeLeverageBps, address(this), keeper);
        hedgePositionId = positionId;
        lastFundingAt = block.timestamp;
        emit HedgeOpened(positionId, margin, perp.getPosition(positionId).notional, fee);
    }

    function closeHedge() external onlyKeeper nonReentrant returns (uint256 payout) {
        uint256 positionId = hedgePositionId;
        if (positionId == 0) revert NoHedge();
        if (perp.getPosition(positionId).status == NaryxIsolatedPerp.Status.Open) perp.close(positionId);
        payout = _syncHedge();
    }

    /// @notice Settles keeper-reported funding on the hedge against the buffer: a positive amount is paid in by the
    /// keeper, a negative one paid out to it. Bounded per call by fundingCapBps of hedge notional, at most hourly.
    function accrueFunding(int256 amount) external onlyKeeper nonReentrant {
        uint256 positionId = hedgePositionId;
        if (positionId == 0) revert NoHedge();
        uint256 nextAt = lastFundingAt + FUNDING_INTERVAL_SECONDS;
        if (block.timestamp < nextAt) revert FundingTooSoon(nextAt);
        uint256 cap = Math.mulDiv(perp.getPosition(positionId).notional, fundingCapBps, BPS);
        uint256 magnitude = amount >= 0 ? uint256(amount) : uint256(-amount);
        if (magnitude > cap) revert FundingTooLarge(magnitude, cap);
        lastFundingAt = block.timestamp;
        if (amount >= 0) {
            usdc.safeTransferFrom(msg.sender, address(this), magnitude);
            bufferAtoms += magnitude;
        } else {
            _spendBuffer(magnitude);
            usdc.safeTransfer(msg.sender, magnitude);
        }
        emit FundingAccrued(amount, bufferAtoms);
    }

    /// @inheritdoc IUnderwriter
    function underwrite(uint256 coverId, uint256 premiumAtoms, uint256 lockAtoms) external onlyCover nonReentrant {
        if (lockOf[coverId] != 0) revert InvalidLock(coverId);
        uint256 lock = premiumAtoms + lockAtoms;
        if (lock == 0) revert InvalidAmount();
        bufferAtoms += premiumAtoms;
        _spendBuffer(lock);
        lockOf[coverId] = lock;
        lockedAtoms += lock;
        uint256 navAtoms = navBreakdown().total;
        if (bufferAtoms * BPS < navAtoms * minFreeBufferBps) revert UnderwritingPaused(bufferAtoms, navAtoms);
        emit Underwritten(coverId, premiumAtoms, lock);
    }

    /// @inheritdoc IUnderwriter
    function settle(uint256 coverId, uint256 payoutToBuyer) external onlyCover nonReentrant {
        uint256 lock = lockOf[coverId];
        if (lock == 0 || payoutToBuyer > lock) revert InvalidLock(coverId);
        delete lockOf[coverId];
        lockedAtoms -= lock;
        bufferAtoms += lock - payoutToBuyer;
        if (payoutToBuyer > 0) usdc.safeTransfer(cover, payoutToBuyer);
        emit CoverSettled(coverId, lock, payoutToBuyer);
    }

    /// @inheritdoc IUnderwriter
    function canUnderwrite(uint256 premiumAtoms, uint256 lockAtoms) external view returns (bool) {
        if (bufferAtoms < lockAtoms) return false;
        uint256 freeAfter = bufferAtoms - lockAtoms;
        return freeAfter * BPS >= (navBreakdown().total + premiumAtoms) * minFreeBufferBps;
    }

    /// @notice Lends margin + open fee from the buffer, up to ltvBps of the pledged shares' NAV value, into an
    /// isolated perp owned by this vault with the borrower as delegate.
    function marginOpen(uint256 pledgedShares, NaryxIsolatedPerp.Side side, uint256 leverageBps)
        external
        nonReentrant
        returns (uint256 loanId)
    {
        uint256 available = sharesOf[msg.sender] - pledgedOf[msg.sender];
        if (pledgedShares == 0 || pledgedShares > available) revert InsufficientShares(available, pledgedShares);
        _syncHedge();
        uint256 maxLoan =
            Math.mulDiv(Math.mulDiv(pledgedShares, navBreakdown().total, totalShares + VIRTUAL_SHARES), ltvBps, BPS);
        (uint256 margin, uint256 principal) = _marginFor(maxLoan, leverageBps);
        _spendBuffer(principal);
        loansOutstandingAtoms += principal;
        pledgedOf[msg.sender] += pledgedShares;
        usdc.forceApprove(address(perp), principal);
        uint256 positionId = perp.open(symbol, side, margin, leverageBps, address(this), msg.sender);

        loanId = nextLoanId++;
        _loans[loanId] = Loan({
            borrower: msg.sender, positionId: positionId, pledgedShares: pledgedShares, principal: principal, open: true
        });
        emit MarginOpened(loanId, msg.sender, positionId, pledgedShares, principal);
    }

    function marginClose(uint256 loanId) external nonReentrant {
        Loan storage loan = _openLoan(loanId);
        if (msg.sender != loan.borrower) revert UnauthorizedCaller();
        if (perp.getPosition(loan.positionId).status == NaryxIsolatedPerp.Status.Open) perp.close(loan.positionId);
        _settleLoan(loanId, loan);
    }

    /// @notice Settles a loan whose position the borrower closed directly or someone liquidated.
    function marginSettle(uint256 loanId) external nonReentrant {
        Loan storage loan = _openLoan(loanId);
        if (perp.getPosition(loan.positionId).status == NaryxIsolatedPerp.Status.Open) {
            revert PositionStillOpen(loan.positionId);
        }
        _settleLoan(loanId, loan);
    }

    function nav() external view returns (uint256) {
        return navBreakdown().total;
    }

    function navBreakdown() public view returns (Nav memory current) {
        current.markE8 = _mark();
        current.tokenValue = Math.mulDiv(tokensHeld, current.markE8, VALUE_SCALE);
        current.buffer = bufferAtoms;
        current.locked = lockedAtoms;
        current.loans = loansOutstandingAtoms;
        uint256 positionId = hedgePositionId;
        if (positionId != 0) {
            NaryxIsolatedPerp.Position memory hedge = perp.getPosition(positionId);
            current.hedgeValue = hedge.status == NaryxIsolatedPerp.Status.Open
                ? perp.payoutAt(positionId, current.markE8)
                : hedge.payout;
        }
        current.total = current.tokenValue + current.buffer + current.locked + current.hedgeValue + current.loans;
    }

    /// @notice A holder's redeemable value at NAV, rounded down.
    function claimOf(address holder) external view returns (uint256) {
        return Math.mulDiv(sharesOf[holder], navBreakdown().total, totalShares + VIRTUAL_SHARES);
    }

    function getLoan(uint256 loanId) external view returns (Loan memory) {
        return _loans[loanId];
    }

    function _withdrawalSplit(uint256 shares, uint256 value, uint256 markE8)
        private
        view
        returns (uint256 tokensOut, uint256 usdcOut)
    {
        tokensOut = Math.mulDiv(tokensHeld, shares, totalShares + VIRTUAL_SHARES);
        uint256 tokenValueUp = Math.mulDiv(tokensOut, markE8, VALUE_SCALE, Math.Rounding.Ceil);
        if (tokenValueUp > value) {
            tokensOut = Math.mulDiv(value, VALUE_SCALE, markE8);
            tokenValueUp = Math.mulDiv(tokensOut, markE8, VALUE_SCALE, Math.Rounding.Ceil);
        }
        uint256 usdcDue = value - tokenValueUp;
        usdcOut = Math.min(usdcDue, bufferAtoms);
        tokensOut += Math.mulDiv(usdcDue - usdcOut, VALUE_SCALE, markE8);
        if (tokensOut > tokensHeld) revert InsufficientLiquidity();
    }

    function _marginFor(uint256 maxLoan, uint256 leverageBps) private view returns (uint256 margin, uint256 loan) {
        uint256 feeBps = perp.getMarket(symbol).config.takerFeeBps;
        margin = Math.mulDiv(maxLoan, BPS * BPS, BPS * BPS + leverageBps * feeBps);
        loan = margin + perp.openFee(symbol, margin, leverageBps);
        if (loan > maxLoan) {
            margin -= 1;
            loan = margin + perp.openFee(symbol, margin, leverageBps);
        }
        if (margin == 0) revert InvalidAmount();
    }

    function _settleLoan(uint256 loanId, Loan storage loan) private {
        uint256 navFace = navBreakdown().total;
        uint256 payout = perp.getPosition(loan.positionId).payout;
        address borrower = loan.borrower;
        uint256 pledged = loan.pledgedShares;
        uint256 principal = loan.principal;
        loan.open = false;
        pledgedOf[borrower] -= pledged;
        loansOutstandingAtoms -= principal;

        uint256 profit;
        uint256 burned;
        uint256 badDebt;
        if (payout >= principal) {
            profit = payout - principal;
            bufferAtoms += principal;
        } else {
            bufferAtoms += payout;
            (burned, badDebt) = _burnForShortfall(borrower, pledged, principal - payout, navFace);
        }
        if (profit > 0) usdc.safeTransfer(borrower, profit);
        emit MarginSettled(loanId, borrower, payout, profit, burned, badDebt);
    }

    /// Burns the borrower's shares worth the shortfall at the pre-loss NAV, rounded up; whatever the pledge cannot
    /// cover is bad debt that every holder absorbs.
    function _burnForShortfall(address borrower, uint256 pledged, uint256 shortfall, uint256 navFace)
        private
        returns (uint256 burned, uint256 badDebt)
    {
        burned = Math.mulDiv(shortfall, totalShares + VIRTUAL_SHARES, navFace, Math.Rounding.Ceil);
        if (burned > pledged) {
            burned = pledged;
            badDebt = shortfall - Math.mulDiv(pledged, navFace, totalShares + VIRTUAL_SHARES);
            badDebtAtoms += badDebt;
        }
        sharesOf[borrower] -= burned;
        totalShares -= burned;
    }

    function _syncHedge() private returns (uint256 payout) {
        uint256 positionId = hedgePositionId;
        if (positionId == 0) return 0;
        NaryxIsolatedPerp.Position memory hedge = perp.getPosition(positionId);
        if (hedge.status == NaryxIsolatedPerp.Status.Open) return 0;
        payout = hedge.payout;
        bufferAtoms += payout;
        hedgePositionId = 0;
        emit HedgeClosed(positionId, payout);
    }

    function _spendBuffer(uint256 amount) private {
        if (amount > bufferAtoms) revert InsufficientBuffer(bufferAtoms, amount);
        bufferAtoms -= amount;
    }

    function _openLoan(uint256 loanId) private view returns (Loan storage loan) {
        loan = _loans[loanId];
        if (!loan.open) revert LoanNotOpen(loanId);
    }

    function _mark() private view returns (uint256 markE8) {
        (markE8,) = relay.latest(symbol, maxPriceAgeSeconds);
    }
}
