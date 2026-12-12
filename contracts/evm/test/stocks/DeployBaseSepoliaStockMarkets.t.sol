// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Test} from "forge-std/Test.sol";
import {DeployBaseSepoliaStockMarkets} from "../../script/DeployBaseSepoliaStockMarkets.s.sol";

contract DeployBaseSepoliaStockMarketsTest is Test {
    DeployBaseSepoliaStockMarkets internal script;
    uint64[12] internal prices;

    function setUp() public {
        script = new DeployBaseSepoliaStockMarkets();
        vm.warp(1000);
    }

    function testRefusesMainnet() public {
        vm.chainId(8453);
        vm.expectRevert(abi.encodeWithSelector(DeployBaseSepoliaStockMarkets.BaseSepoliaOnly.selector, 8453));
        script.run(address(1), address(2), 1000, prices);
    }

    function testRefusesSharedAuthority() public {
        vm.chainId(84532);
        vm.expectRevert(DeployBaseSepoliaStockMarkets.InvalidAuthorities.selector);
        script.run(address(1), address(1), 1000, prices);
    }

    function testRefusesStaleOrFutureMark() public {
        vm.chainId(84532);
        vm.expectRevert(DeployBaseSepoliaStockMarkets.InvalidInitialMark.selector);
        script.run(address(1), address(2), 879, prices);
        vm.expectRevert(DeployBaseSepoliaStockMarkets.InvalidInitialMark.selector);
        script.run(address(1), address(2), 1001, prices);
    }

    function testRefusesZeroPrice() public {
        vm.chainId(84532);
        vm.expectRevert(DeployBaseSepoliaStockMarkets.InvalidInitialMark.selector);
        script.run(address(1), address(2), 1000, prices);
    }
}
