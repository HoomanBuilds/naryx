// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Test} from "forge-std/Test.sol";
import {DeployLocalStockMarkets} from "../../script/DeployLocalStockMarkets.s.sol";

contract DeployLocalStockMarketsTest is Test {
    function testRefusesEveryChainButLocal() public {
        DeployLocalStockMarkets script = new DeployLocalStockMarkets();
        vm.chainId(84_532);
        vm.expectRevert(abi.encodeWithSelector(DeployLocalStockMarkets.LocalChainOnly.selector, 84_532));
        script.run();
    }
}
