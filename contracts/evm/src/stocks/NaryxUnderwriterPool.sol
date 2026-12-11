// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Ownable} from "openzeppelin-contracts/access/Ownable.sol";
import {Ownable2Step} from "openzeppelin-contracts/access/Ownable2Step.sol";
import {IERC20} from "openzeppelin-contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "openzeppelin-contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "openzeppelin-contracts/utils/ReentrancyGuard.sol";
import {IUnderwriter} from "./IUnderwriter.sol";
import {StocksChain} from "./StocksChain.sol";

/// @notice A standalone USDC pool that underwrites touch covers for one cover contract. Every USDC the pool holds
/// beyond its locks is free; the owner withdraws only free balance.
contract NaryxUnderwriterPool is IUnderwriter, Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    IERC20 public immutable usdc;
    address public immutable cover;
    uint256 public lockedAtoms;
    mapping(uint256 coverId => uint256) public lockOf;

    error UnauthorizedCaller();
    error InvalidAddress();
    error InvalidAmount();
    error InsufficientFree(uint256 freeAtoms, uint256 amount);
    error InvalidLock(uint256 coverId);

    event Funded(address indexed funder, uint256 amount);
    event Withdrawn(address indexed to, uint256 amount);
    event Underwritten(uint256 indexed coverId, uint256 premiumAtoms, uint256 lockedAtoms);
    event Settled(uint256 indexed coverId, uint256 releasedAtoms, uint256 paidAtoms);

    constructor(address owner_, IERC20 usdc_, address cover_) Ownable(owner_) {
        StocksChain.requireSupported();
        if (address(usdc_) == address(0) || cover_ == address(0)) revert InvalidAddress();
        usdc = usdc_;
        cover = cover_;
    }

    modifier onlyCover() {
        if (msg.sender != cover) revert UnauthorizedCaller();
        _;
    }

    function fund(uint256 amount) external nonReentrant {
        if (amount == 0) revert InvalidAmount();
        usdc.safeTransferFrom(msg.sender, address(this), amount);
        emit Funded(msg.sender, amount);
    }

    function withdraw(uint256 amount, address to) external onlyOwner nonReentrant {
        if (to == address(0)) revert InvalidAddress();
        uint256 free = freeAtoms();
        if (amount == 0 || amount > free) revert InsufficientFree(free, amount);
        usdc.safeTransfer(to, amount);
        emit Withdrawn(to, amount);
    }

    function underwrite(uint256 coverId, uint256 premiumAtoms, uint256 lockAtoms) external onlyCover nonReentrant {
        if (lockOf[coverId] != 0) revert InvalidLock(coverId);
        uint256 lock = premiumAtoms + lockAtoms;
        uint256 free = freeAtoms();
        if (lock == 0 || lock > free) revert InsufficientFree(free, lock);
        lockOf[coverId] = lock;
        lockedAtoms += lock;
        emit Underwritten(coverId, premiumAtoms, lock);
    }

    function settle(uint256 coverId, uint256 payoutToBuyer) external onlyCover nonReentrant {
        uint256 lock = lockOf[coverId];
        if (lock == 0 || payoutToBuyer > lock) revert InvalidLock(coverId);
        delete lockOf[coverId];
        lockedAtoms -= lock;
        if (payoutToBuyer > 0) usdc.safeTransfer(cover, payoutToBuyer);
        emit Settled(coverId, lock, payoutToBuyer);
    }

    /// @notice The premium arrives before `underwrite`, so only `lockAtoms` must already be free.
    function canUnderwrite(uint256, uint256 lockAtoms) external view returns (bool) {
        return lockAtoms <= freeAtoms();
    }

    function freeAtoms() public view returns (uint256) {
        return usdc.balanceOf(address(this)) - lockedAtoms;
    }
}
