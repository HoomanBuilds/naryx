// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {NaryxIsolatedPerp} from "../../src/stocks/NaryxIsolatedPerp.sol";
import {NaryxTouchCover} from "../../src/stocks/NaryxTouchCover.sol";
import {NaryxRefundRouter} from "../../src/stocks/NaryxRefundRouter.sol";
import {StocksFixture} from "./StocksFixture.sol";

contract NaryxRefundRouterTest is StocksFixture {
    NaryxIsolatedPerp.Side internal constant LONG = NaryxIsolatedPerp.Side.Long;
    NaryxIsolatedPerp.Side internal constant SHORT = NaryxIsolatedPerp.Side.Short;
    NaryxTouchCover.Direction internal constant DOWN = NaryxTouchCover.Direction.Down;
    NaryxTouchCover.Direction internal constant UP = NaryxTouchCover.Direction.Up;

    function setUp() public {
        _deploySuite();
        _listPerp(NVDA, 100_000, 500, 10, 10_000);
        _fundLp(1_000_000e6);
        _fundPool(100_000e6);
        _fund(alice, address(router), 100_000e6);
    }

    function _openRefunded(NaryxIsolatedPerp.Side side, uint256 levelE8, uint256 maxLoss)
        internal
        returns (uint256 positionId, uint256 coverId)
    {
        NaryxTouchCover.Quote memory quote = _quote(alice, NVDA, side == LONG ? DOWN : UP, levelE8, 1000e6, 50e6, 1);
        bytes memory signature = _sign(quote);
        vm.prank(alice);
        return router.openRefunded(NVDA, side, 1000e6, 50_000, quote, signature, maxLoss);
    }

    function testOpenRefundedOpensThePositionAndItsCoverForTheCaller() public {
        (uint256 positionId, uint256 coverId) = _openRefunded(LONG, 85e8 + 1, 1055e6);
        NaryxIsolatedPerp.Position memory position = perp.getPosition(positionId);
        assertEq(position.owner, alice);
        assertEq(position.delegate, address(router));
        NaryxTouchCover.Cover memory bought = cover.getCover(coverId);
        assertEq(bought.owner, alice);
        assertEq(cover.getWindow(bought.windowId).levelE8, 85e8 + 1);
        assertEq(router.coversOfPosition(positionId)[0], coverId);
        assertEq(usdc.balanceOf(alice), 100_000e6 - 1055e6);
        assertEq(usdc.balanceOf(address(router)), 0);

        (positionId, coverId) = _openShort();
        assertEq(uint8(cover.getWindow(cover.getCover(coverId).windowId).direction), uint8(UP));
    }

    function _openShort() internal returns (uint256, uint256) {
        NaryxTouchCover.Quote memory quote = _quote(alice, NVDA, UP, 115e8 - 1, 1000e6, 50e6, 2);
        bytes memory signature = _sign(quote);
        vm.prank(alice);
        return router.openRefunded(NVDA, SHORT, 1000e6, 50_000, quote, signature, 1055e6);
    }

    function testOpenRefundedBoundsTheCallersDebit() public {
        NaryxTouchCover.Quote memory quote = _quote(alice, NVDA, DOWN, 86e8, 1000e6, 50e6, 1);
        bytes memory signature = _sign(quote);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(NaryxRefundRouter.MaxLossExceeded.selector, 1055e6, 1055e6 - 1));
        router.openRefunded(NVDA, LONG, 1000e6, 50_000, quote, signature, 1055e6 - 1);
    }

    function testOpenRefundedRequiresTheLiquidationToClearTheLevel() public {
        NaryxTouchCover.Quote memory quote = _quote(alice, NVDA, DOWN, 85e8, 1000e6, 50e6, 1);
        bytes memory signature = _sign(quote);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(NaryxRefundRouter.LevelNotCleared.selector, 85e8, 85e8 + 1));
        router.openRefunded(NVDA, LONG, 1000e6, 50_000, quote, signature, type(uint256).max);

        quote = _quote(alice, NVDA, UP, 115e8, 1000e6, 50e6, 1);
        signature = _sign(quote);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(NaryxRefundRouter.LevelNotCleared.selector, 115e8, 115e8 - 1));
        router.openRefunded(NVDA, SHORT, 1000e6, 50_000, quote, signature, type(uint256).max);
    }

    function testOpenRefundedRejectsQuotesForAnotherBuyerSymbolSideOrEndedWindow() public {
        NaryxTouchCover.Quote[4] memory quotes = [
            _quote(bob, NVDA, DOWN, 86e8, 1000e6, 50e6, 1),
            _quote(alice, TSLA, DOWN, 86e8, 1000e6, 50e6, 1),
            _quote(alice, NVDA, UP, 86e8, 1000e6, 50e6, 1),
            _quote(alice, NVDA, DOWN, 86e8, 1000e6, 50e6, 1)
        ];
        quotes[3].startHour -= 2 hours;
        quotes[3].endHour = quotes[3].startHour + 2 hours;
        for (uint256 i; i < 4; ++i) {
            bytes memory signature = _sign(quotes[i]);
            vm.prank(alice);
            vm.expectRevert(
                i < 3
                    ? abi.encodeWithSelector(NaryxRefundRouter.QuoteMismatch.selector)
                    : abi.encodeWithSelector(NaryxRefundRouter.WindowEnded.selector, quotes[3].endHour)
            );
            router.openRefunded(NVDA, LONG, 1000e6, 50_000, quotes[i], signature, type(uint256).max);
        }
    }

    function testProtectPositionCoversAnOwnOpenPositionForThePremiumOnly() public {
        vm.startPrank(alice);
        usdc.approve(address(perp), type(uint256).max);
        uint256 positionId = perp.open(NVDA, LONG, 1000e6, 50_000, alice, address(0));
        vm.stopPrank();
        NaryxTouchCover.Quote memory quote = _quote(alice, NVDA, DOWN, 86e8, 1000e6, 50e6, 1);
        bytes memory signature = _sign(quote);

        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(NaryxRefundRouter.NotPositionOwner.selector, positionId));
        router.protectPosition(positionId, quote, signature);

        NaryxTouchCover.Quote memory tooClose = _quote(alice, NVDA, DOWN, 85e8, 1000e6, 50e6, 2);
        bytes memory tooCloseSignature = _sign(tooClose);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(NaryxRefundRouter.LevelNotCleared.selector, 85e8, 85e8 + 1));
        router.protectPosition(positionId, tooClose, tooCloseSignature);

        uint256 before = usdc.balanceOf(alice);
        vm.prank(alice);
        uint256 coverId = router.protectPosition(positionId, quote, signature);
        assertEq(before - usdc.balanceOf(alice), 50e6);
        assertEq(router.coversOfPosition(positionId)[0], coverId);

        vm.prank(alice);
        perp.close(positionId);
        quote.nonce = 3;
        signature = _sign(quote);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(NaryxRefundRouter.NotPositionOwner.selector, positionId));
        router.protectPosition(positionId, quote, signature);
    }

    function testLiquidationOfARefundedLongTouchesItsWindowAndTheCoverPays() public {
        (uint256 positionId, uint256 coverId) = _openRefunded(LONG, 85e8 + 1, 1055e6);
        vm.warp(block.timestamp + 10 minutes);
        _post(NVDA, 85e8 + 1);
        perp.liquidate(positionId);

        NaryxTouchCover.Cover memory bought = cover.getCover(coverId);
        vm.warp(cover.getWindow(bought.windowId).endHour + 300);
        _post(NVDA, 100e8);
        cover.resolve(bought.windowId);
        uint256 before = usdc.balanceOf(alice);
        cover.claim(coverId);
        assertEq(usdc.balanceOf(alice), before + 1000e6);
    }

    function testFuzzDebitNeverExceedsMaxLoss(uint256 margin, uint256 leverageBps, uint256 premium, uint256 maxLoss)
        public
    {
        margin = bound(margin, 1e6, 10_000e6);
        leverageBps = bound(leverageBps, 10_000, 100_000);
        premium = bound(premium, 0, 999e6);
        uint256 notional = margin * leverageBps / 10_000;
        uint256 cost = margin + (notional * 10 + 9_999) / 10_000 + premium;
        maxLoss = bound(maxLoss, cost > 100e6 ? cost - 100e6 : 0, cost + 100e6);
        uint256 level = perp.liquidationPriceAt(margin, notional, NVDA_PRICE, 500, LONG);
        if (level == 0) level = 1;

        NaryxTouchCover.Quote memory quote = _quote(alice, NVDA, DOWN, level, 1000e6, premium, 1);
        bytes memory signature = _sign(quote);
        uint256 before = usdc.balanceOf(alice);
        if (maxLoss < cost) {
            vm.expectRevert(abi.encodeWithSelector(NaryxRefundRouter.MaxLossExceeded.selector, cost, maxLoss));
        }
        vm.prank(alice);
        router.openRefunded(NVDA, LONG, margin, leverageBps, quote, signature, maxLoss);
        if (maxLoss >= cost) assertEq(before - usdc.balanceOf(alice), cost);
    }

    function testOpenRefundedRejectsAWindowThatAlreadyTouchedTheLevel() public {
        vm.warp(block.timestamp + 1);
        _post(NVDA, 85e8);
        vm.warp(block.timestamp + 1);
        _post(NVDA, NVDA_PRICE);
        NaryxTouchCover.Quote memory quote = _quote(alice, NVDA, DOWN, 86e8, 1000e6, 50e6, 1);
        bytes memory signature = _sign(quote);
        bytes32 windowId = cover.windowIdOf(NVDA, quote.startHour, quote.endHour, DOWN, 86e8);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(NaryxTouchCover.AlreadyTouched.selector, windowId));
        router.openRefunded(NVDA, LONG, 1000e6, 50_000, quote, signature, type(uint256).max);
    }
}
