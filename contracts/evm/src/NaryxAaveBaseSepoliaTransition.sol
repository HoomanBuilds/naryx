// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {IERC20} from "openzeppelin-contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "openzeppelin-contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "openzeppelin-contracts/utils/ReentrancyGuard.sol";
import {IAaveV3Pool} from "./interfaces/IAaveV3Pool.sol";

interface IAaveTransitionProvider {
    function getPool() external view returns (address);
}

interface IAaveTransitionReserves {
    function getReserveTokensAddresses(address asset) external view returns (address, address, address);
}

contract NaryxAaveBaseSepoliaTransition is ReentrancyGuard {
    using SafeERC20 for IERC20;

    IAaveV3Pool public constant POOL = IAaveV3Pool(0x8bAB6d1b75f19e9eD9fCe8b9BD338844fF79aE27);
    IERC20 public constant WETH = IERC20(0x4200000000000000000000000000000000000006);
    IERC20 public constant USDC = IERC20(0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f);
    IERC20 public constant A_WETH = IERC20(0x73a5bB60b0B0fc35710DDc0ea9c407031E31Bdbb);
    IERC20 public constant VARIABLE_DEBT_USDC = IERC20(0xFB3e85601b7fEb3691bbb8779Ef0E1069E347204);

    struct Limits {
        uint128 repayAtoms;
        uint128 releaseAtoms;
        uint128 minimumCashAtoms;
        uint128 minimumSuppliedAtoms;
        uint128 maximumDebtAtoms;
        uint128 minimumHealth;
        uint64 deadline;
    }

    error UnsupportedPool();
    error InvalidLimits();
    error BalanceBound();
    error DebtBound();
    error HealthBound();

    event TransitionSettled(
        address indexed owner,
        uint256 repaid,
        uint256 released,
        uint256 cashAfter,
        uint256 suppliedAfter,
        uint256 variableDebtAfter,
        uint256 healthAfter
    );

    function execute(Limits calldata limits) external nonReentrant {
        _checkPool();
        if (limits.repayAtoms == 0 || limits.minimumHealth < 1e18 || limits.deadline < block.timestamp
            || limits.deadline > block.timestamp + 600) revert InvalidLimits();

        address owner = msg.sender;
        if (USDC.balanceOf(owner) < uint256(limits.repayAtoms) + limits.minimumCashAtoms
            || A_WETH.balanceOf(owner) < uint256(limits.releaseAtoms) + limits.minimumSuppliedAtoms) revert BalanceBound();
        if (VARIABLE_DEBT_USDC.balanceOf(owner) < limits.repayAtoms) revert DebtBound();

        uint256 cashBefore = USDC.balanceOf(address(this));
        USDC.safeTransferFrom(owner, address(this), limits.repayAtoms);
        USDC.forceApprove(address(POOL), limits.repayAtoms);
        uint256 repaid = POOL.repay(address(USDC), limits.repayAtoms, 2, owner);
        USDC.forceApprove(address(POOL), 0);
        if (repaid != limits.repayAtoms || USDC.balanceOf(address(this)) != cashBefore) revert DebtBound();

        if (limits.releaseAtoms != 0) {
            uint256 wethBefore = WETH.balanceOf(owner);
            A_WETH.safeTransferFrom(owner, address(this), limits.releaseAtoms);
            if (POOL.withdraw(address(WETH), limits.releaseAtoms, owner) != limits.releaseAtoms
                || WETH.balanceOf(owner) != wethBefore + limits.releaseAtoms) revert BalanceBound();
        }

        uint256 cash = USDC.balanceOf(owner);
        uint256 supplied = A_WETH.balanceOf(owner);
        uint256 debt = VARIABLE_DEBT_USDC.balanceOf(owner);
        (,,,,, uint256 health) = POOL.getUserAccountData(owner);
        if (cash < limits.minimumCashAtoms || supplied < limits.minimumSuppliedAtoms) revert BalanceBound();
        if (debt > limits.maximumDebtAtoms) revert DebtBound();
        if (health < limits.minimumHealth) revert HealthBound();
        emit TransitionSettled(owner, repaid, limits.releaseAtoms, cash, supplied, debt, health);
    }

    function _checkPool() private view {
        if (block.chainid != 84532) revert UnsupportedPool();
        if (IAaveTransitionProvider(0xE4C23309117Aa30342BFaae6c95c6478e0A4Ad00).getPool() != address(POOL)) {
            revert UnsupportedPool();
        }
        IAaveTransitionReserves reserves = IAaveTransitionReserves(0xBc9f5b7E248451CdD7cA54e717a2BFe1F32b566b);
        (address aWeth,,) = reserves.getReserveTokensAddresses(address(WETH));
        (,, address debtUsdc) = reserves.getReserveTokensAddresses(address(USDC));
        if (aWeth != address(A_WETH) || debtUsdc != address(VARIABLE_DEBT_USDC)) revert UnsupportedPool();
    }
}
