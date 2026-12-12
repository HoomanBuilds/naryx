// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {StockMarketsDeployment} from "./DeployLocalStockMarkets.s.sol";

contract DeployBaseSepoliaStockMarkets is StockMarketsDeployment {
    error BaseSepoliaOnly(uint256 chainId);
    error InvalidAuthorities();
    error InvalidInitialMark();

    function run(address oracle, address quoter, uint64 publishTime, uint64[12] calldata pricesE8)
        external
        returns (Suite memory suite)
    {
        if (block.chainid != 84_532) revert BaseSepoliaOnly(block.chainid);
        if (oracle == address(0) || quoter == address(0) || oracle == quoter) revert InvalidAuthorities();
        if (publishTime == 0 || publishTime > block.timestamp || block.timestamp - publishTime > 120) {
            revert InvalidInitialMark();
        }
        Asset[12] memory list = assets();
        for (uint256 i; i < list.length; ++i) {
            if (pricesE8[i] == 0) revert InvalidInitialMark();
            list[i].priceE8 = pricesE8[i];
        }
        return _deploy(
            list,
            Config({
                oracle: oracle,
                quoter: quoter,
                publishTime: publishTime,
                faucetCap: 50_000_000e6,
                output: "../../deployments/evm/base-sepolia/stock-markets.json"
            })
        );
    }
}
