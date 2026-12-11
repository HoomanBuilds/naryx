// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

/// @notice Capital behind touch covers. The cover contract sends the premium first, then calls `underwrite`, which
/// must lock premium + lockAtoms for the cover or revert. `settle` releases that lock and transfers exactly
/// `payoutToBuyer` USDC to the cover contract.
interface IUnderwriter {
    function underwrite(uint256 coverId, uint256 premiumAtoms, uint256 lockAtoms) external;

    function settle(uint256 coverId, uint256 payoutToBuyer) external;

    function canUnderwrite(uint256 premiumAtoms, uint256 lockAtoms) external view returns (bool);
}
