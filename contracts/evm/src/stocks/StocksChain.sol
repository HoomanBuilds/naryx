// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

/// @notice The stocks suite runs on Base Sepolia and local chains only; construction reverts anywhere else.
library StocksChain {
    uint256 internal constant BASE_SEPOLIA_CHAIN_ID = 84_532;
    uint256 internal constant FOUNDRY_CHAIN_ID = 31_337;
    uint256 internal constant LOCAL_CHAIN_ID = 31_338;

    error UnsupportedChain(uint256 chainId);

    function requireSupported() internal view {
        if (
            block.chainid != BASE_SEPOLIA_CHAIN_ID && block.chainid != FOUNDRY_CHAIN_ID
                && block.chainid != LOCAL_CHAIN_ID
        ) revert UnsupportedChain(block.chainid);
    }
}
