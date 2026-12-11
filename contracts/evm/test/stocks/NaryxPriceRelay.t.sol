// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Ownable} from "openzeppelin-contracts/access/Ownable.sol";
import {NaryxPriceRelay} from "../../src/stocks/NaryxPriceRelay.sol";
import {StocksChain} from "../../src/stocks/StocksChain.sol";
import {StocksFixture} from "./StocksFixture.sol";

contract NaryxPriceRelayTest is StocksFixture {
    function setUp() public {
        _deploySuite();
    }

    function testPostSkipsNotNewerAndRecordsOnlyAcceptedExtremes() public {
        uint256 t = block.timestamp;
        NaryxPriceRelay.PriceUpdate[] memory updates = new NaryxPriceRelay.PriceUpdate[](4);
        updates[0] = NaryxPriceRelay.PriceUpdate(NVDA, 90e8, uint64(t));
        updates[1] = NaryxPriceRelay.PriceUpdate(NVDA, 80e8, uint64(t - 1));
        updates[2] = NaryxPriceRelay.PriceUpdate(NVDA, 95e8, uint64(t + 10));
        updates[3] = NaryxPriceRelay.PriceUpdate(TSLA, 200e8, uint64(t + 30));
        vm.prank(oracle);
        assertEq(relay.post(updates), 2);

        (uint256 price, uint256 publishTime) = relay.latest(NVDA, 0);
        assertEq(price, 95e8);
        assertEq(publishTime, t + 10);
        uint256 hourStart = t / 3600 * 3600;
        (uint256 low, uint256 high, uint256 posts) = relay.extremes(NVDA, hourStart, hourStart + 3600);
        assertEq(low, 95e8);
        assertEq(high, NVDA_PRICE);
        assertEq(posts, 2);
        (price,) = relay.latest(TSLA, 0);
        assertEq(price, 200e8);
    }

    function testPostRejectsBadInputAndCallers() public {
        NaryxPriceRelay.PriceUpdate[] memory updates = new NaryxPriceRelay.PriceUpdate[](1);
        updates[0] = NaryxPriceRelay.PriceUpdate(NVDA, 1e8, uint64(block.timestamp + 31));
        vm.expectRevert(NaryxPriceRelay.UnauthorizedCaller.selector);
        relay.post(updates);

        vm.startPrank(oracle);
        vm.expectRevert(abi.encodeWithSelector(NaryxPriceRelay.FuturePublishTime.selector, NVDA, block.timestamp + 31));
        relay.post(updates);
        updates[0] = NaryxPriceRelay.PriceUpdate(NVDA, 0, uint64(block.timestamp + 1));
        vm.expectRevert(abi.encodeWithSelector(NaryxPriceRelay.InvalidPrice.selector, NVDA));
        relay.post(updates);
        vm.stopPrank();
    }

    function testLatestRevertsWhenMissingOrStale() public {
        vm.expectRevert(abi.encodeWithSelector(NaryxPriceRelay.NoPrice.selector, TSLA));
        relay.latest(TSLA, 1 days);
        uint256 published = block.timestamp;
        vm.warp(published + 60);
        relay.latest(NVDA, 60);
        vm.expectRevert(abi.encodeWithSelector(NaryxPriceRelay.StalePrice.selector, NVDA, published, 59));
        relay.latest(NVDA, 59);
    }

    function testExtremesAggregateBucketsWithinBoundedRange() public {
        uint256 h = block.timestamp / 3600 * 3600;
        vm.warp(h + 3600);
        _post(NVDA, 120e8);
        vm.warp(h + 2 * 3600 + 5);
        _post(NVDA, 70e8);
        (uint256 low, uint256 high, uint256 posts) = relay.extremes(NVDA, h, h + 3 * 3600);
        assertEq(low, 70e8);
        assertEq(high, 120e8);
        assertEq(posts, 3);
        (low, high, posts) = relay.extremes(NVDA, h + 3 * 3600, h + 27 * 3600);
        assertEq(posts, 0);
        assertEq(low, 0);

        vm.expectRevert(abi.encodeWithSelector(NaryxPriceRelay.InvalidHourRange.selector, h, h + 25 * 3600));
        relay.extremes(NVDA, h, h + 25 * 3600);
        vm.expectRevert(abi.encodeWithSelector(NaryxPriceRelay.InvalidHourRange.selector, h + 1, h + 3600));
        relay.extremes(NVDA, h + 1, h + 3600);
        vm.expectRevert(abi.encodeWithSelector(NaryxPriceRelay.InvalidHourRange.selector, h, h));
        relay.extremes(NVDA, h, h);
    }

    function testOwnerRotatesAuthority() public {
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, address(this)));
        relay.setAuthority(alice);
        vm.startPrank(owner);
        vm.expectRevert(NaryxPriceRelay.InvalidAddress.selector);
        relay.setAuthority(address(0));
        relay.setAuthority(alice);
        vm.stopPrank();
        assertEq(relay.authority(), alice);
        vm.expectRevert(NaryxPriceRelay.UnauthorizedCaller.selector);
        _post(NVDA, 1e8);
    }

    function testSuiteRefusesUnsupportedChains() public {
        vm.chainId(8453);
        vm.expectRevert(abi.encodeWithSelector(StocksChain.UnsupportedChain.selector, 8453));
        new NaryxPriceRelay(owner, oracle);
        vm.chainId(84_532);
        new NaryxPriceRelay(owner, oracle);
        vm.chainId(31_338);
        new NaryxPriceRelay(owner, oracle);
    }
}
