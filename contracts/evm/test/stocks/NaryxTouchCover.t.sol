// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {ECDSA} from "openzeppelin-contracts/utils/cryptography/ECDSA.sol";
import {IUnderwriter} from "../../src/stocks/IUnderwriter.sol";
import {NaryxTouchCover} from "../../src/stocks/NaryxTouchCover.sol";
import {NaryxUnderwriterPool} from "../../src/stocks/NaryxUnderwriterPool.sol";
import {StocksFixture} from "./StocksFixture.sol";

contract NaryxTouchCoverTest is StocksFixture {
    NaryxTouchCover.Direction internal constant DOWN = NaryxTouchCover.Direction.Down;
    NaryxTouchCover.Direction internal constant UP = NaryxTouchCover.Direction.Up;

    function setUp() public {
        _deploySuite();
        _fundPool(100_000e6);
        _fund(alice, address(cover), 100_000e6);
    }

    function _buy(NaryxTouchCover.Quote memory quote) internal returns (uint256 coverId, bytes32 windowId) {
        bytes memory signature = _sign(quote);
        vm.prank(alice);
        (coverId, windowId) = cover.purchase(quote, signature);
    }

    function _expectPurchaseRevert(NaryxTouchCover.Quote memory quote, bytes memory reason) internal {
        bytes memory signature = _sign(quote);
        vm.prank(alice);
        vm.expectRevert(reason);
        cover.purchase(quote, signature);
    }

    function testPurchaseSendsPremiumToUnderwriterAndLocksPayout() public {
        NaryxTouchCover.Quote memory quote = _quote(alice, NVDA, DOWN, 90e8, 1000e6, 100e6, 7);
        (uint256 coverId, bytes32 windowId) = _buy(quote);
        assertEq(coverId, 1);
        assertEq(windowId, cover.windowIdOf(NVDA, quote.startHour, quote.endHour, DOWN, 90e8));
        assertEq(usdc.balanceOf(address(pool)), 100_100e6);
        assertEq(pool.lockedAtoms(), 1000e6);
        assertEq(pool.lockOf(coverId), 1000e6);
        assertEq(usdc.balanceOf(alice), 100_000e6 - 100e6);
        assertTrue(cover.nonceUsed(alice, 7));
        NaryxTouchCover.Cover memory bought = cover.getCover(coverId);
        assertEq(bought.owner, alice);
        assertEq(address(bought.underwriter), address(pool));
        assertTrue(cover.getWindow(windowId).exists);
        assertEq(cover.coversOf(alice, 0, 10)[0], coverId);

        quote.nonce = 8;
        (uint256 second, bytes32 sameWindow) = _buy(quote);
        assertEq(second, 2);
        assertEq(sameWindow, windowId);
    }

    function testQuoteDigestMatchesTheDocumentedEip712Encoding() public view {
        NaryxTouchCover.Quote memory quote = _quote(alice, NVDA, UP, 110e8, 1000e6, 100e6, 1);
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("NaryxTouchCover"),
                keccak256("1"),
                block.chainid,
                address(cover)
            )
        );
        bytes32 structHash = keccak256(
            abi.encode(
                keccak256(
                    "CoverQuote(address buyer,bytes32 symbol,uint64 startHour,uint64 endHour,uint8 direction,uint64 levelE8,uint128 payoutAtoms,uint128 premiumAtoms,uint64 expiry,uint256 nonce)"
                ),
                quote.buyer,
                quote.symbol,
                quote.startHour,
                quote.endHour,
                uint8(1),
                quote.levelE8,
                quote.payoutAtoms,
                quote.premiumAtoms,
                quote.expiry,
                quote.nonce
            )
        );
        assertEq(cover.domainSeparator(), domain);
        assertEq(this.digestOf(quote), keccak256(abi.encodePacked("\x19\x01", domain, structHash)));
    }

    function testPurchaseRejectsForgedExpiredReplayedOrMalformedQuotes() public {
        NaryxTouchCover.Quote memory quote = _quote(alice, NVDA, DOWN, 90e8, 1000e6, 100e6, 1);
        bytes memory signature = _sign(quote);
        quote.payoutAtoms = 2000e6;
        address recovered = ECDSA.recover(this.digestOf(quote), signature);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(NaryxTouchCover.InvalidSigner.selector, recovered));
        cover.purchase(quote, signature);

        quote = _quote(alice, NVDA, DOWN, 90e8, 1000e6, 100e6, 1);
        bytes memory foreign = _signWith(0xB0B, quote);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(NaryxTouchCover.InvalidSigner.selector, vm.addr(0xB0B)));
        cover.purchase(quote, foreign);

        _buy(quote);
        _expectPurchaseRevert(quote, abi.encodeWithSelector(NaryxTouchCover.NonceUsed.selector, alice, 1));

        quote.nonce = 2;
        quote.premiumAtoms = 1000e6;
        _expectPurchaseRevert(quote, abi.encodeWithSelector(NaryxTouchCover.InvalidQuote.selector));
        quote.premiumAtoms = 100e6;
        quote.levelE8 = 0;
        _expectPurchaseRevert(quote, abi.encodeWithSelector(NaryxTouchCover.InvalidQuote.selector));
        quote.levelE8 = 90e8;
        quote.endHour = quote.startHour + 25 hours;
        _expectPurchaseRevert(quote, abi.encodeWithSelector(NaryxTouchCover.InvalidWindow.selector));
        quote.endHour = quote.startHour;
        _expectPurchaseRevert(quote, abi.encodeWithSelector(NaryxTouchCover.InvalidWindow.selector));
        quote.endHour = quote.startHour + 1 hours + 1;
        _expectPurchaseRevert(quote, abi.encodeWithSelector(NaryxTouchCover.InvalidWindow.selector));
        quote.startHour -= 2 hours;
        quote.endHour = quote.startHour + 1 hours;
        _expectPurchaseRevert(quote, abi.encodeWithSelector(NaryxTouchCover.WindowEnded.selector, quote.endHour));

        quote = _quote(alice, NVDA, DOWN, 90e8, 1000e6, 100e6, 3);
        vm.warp(quote.expiry + 1);
        _expectPurchaseRevert(quote, abi.encodeWithSelector(NaryxTouchCover.QuoteExpired.selector, quote.expiry));
    }

    function testPurchaseNeedsAnUnderwriterThatCanLockThePayout() public {
        NaryxTouchCover.Quote memory quote = _quote(alice, NVDA, DOWN, 90e8, 100_101e6, 100e6, 1);
        _expectPurchaseRevert(
            quote, abi.encodeWithSelector(NaryxUnderwriterPool.InsufficientFree.selector, 100_100e6, 100_101e6)
        );
        assertFalse(pool.canUnderwrite(100e6, 100_001e6));
        assertTrue(pool.canUnderwrite(100e6, 100_000e6));

        NaryxUnderwriterPool nvdaPool = new NaryxUnderwriterPool(owner, usdc, address(cover));
        vm.prank(owner);
        cover.setSymbolUnderwriter(NVDA, nvdaPool);
        quote.payoutAtoms = 100e6 + 1;
        _expectPurchaseRevert(
            quote, abi.encodeWithSelector(NaryxUnderwriterPool.InsufficientFree.selector, 100e6, 100e6 + 1)
        );

        vm.startPrank(owner);
        cover.setSymbolUnderwriter(NVDA, IUnderwriter(address(0)));
        cover.setDefaultUnderwriter(IUnderwriter(address(0)));
        vm.stopPrank();
        _expectPurchaseRevert(quote, abi.encodeWithSelector(NaryxTouchCover.NoUnderwriter.selector, NVDA));

        vm.expectRevert(NaryxUnderwriterPool.UnauthorizedCaller.selector);
        pool.underwrite(99, 0, 1);
        vm.expectRevert(NaryxUnderwriterPool.UnauthorizedCaller.selector);
        pool.settle(99, 0);
    }

    function testResolveFromRelayExtremesAfterGrace() public {
        NaryxTouchCover.Quote memory first = _quote(alice, NVDA, DOWN, 90e8, 1000e6, 100e6, 1);
        (, bytes32 touchedDown) = _buy(first);
        (, bytes32 missedDown) = _buy(_quote(alice, NVDA, DOWN, 80e8, 1000e6, 100e6, 2));
        (, bytes32 touchedUp) = _buy(_quote(alice, NVDA, UP, 105e8, 1000e6, 100e6, 3));
        NaryxTouchCover.Quote memory later = _quote(alice, NVDA, UP, 120e8, 1000e6, 100e6, 4);
        later.startHour += 10 hours;
        later.endHour += 10 hours;
        (, bytes32 empty) = _buy(later);

        vm.warp(block.timestamp + 1 hours);
        _post(NVDA, 90e8);
        vm.warp(block.timestamp + 1);
        _post(NVDA, 106e8);
        uint256 end = first.endHour;
        vm.warp(end + 300 - 1);
        vm.expectRevert(abi.encodeWithSelector(NaryxTouchCover.TooEarly.selector, end + 300));
        cover.resolve(touchedDown);
        vm.warp(later.endHour + 300);

        assertEq(uint8(cover.resolve(touchedDown)), uint8(NaryxTouchCover.Outcome.Touched));
        assertEq(uint8(cover.resolve(missedDown)), uint8(NaryxTouchCover.Outcome.NotTouched));
        assertEq(uint8(cover.resolve(touchedUp)), uint8(NaryxTouchCover.Outcome.Touched));
        assertEq(uint8(cover.resolve(empty)), uint8(NaryxTouchCover.Outcome.Void));
        vm.expectRevert(abi.encodeWithSelector(NaryxTouchCover.AlreadyResolved.selector, empty));
        cover.resolve(empty);
        vm.expectRevert(abi.encodeWithSelector(NaryxTouchCover.UnknownWindow.selector, bytes32(0)));
        cover.resolve(bytes32(0));
    }

    function testClaimPaysByOutcomeAndReleasesTheLock() public {
        (uint256 touched, bytes32 touchedWindow) = _buy(_quote(alice, NVDA, DOWN, 95e8, 1000e6, 100e6, 1));
        (uint256 missed, bytes32 missedWindow) = _buy(_quote(alice, NVDA, UP, 101e8, 500e6, 50e6, 2));
        NaryxTouchCover.Quote memory later = _quote(alice, NVDA, UP, 120e8, 300e6, 30e6, 3);
        later.startHour += 10 hours;
        later.endHour += 10 hours;
        (uint256 voided, bytes32 voidWindow) = _buy(later);
        assertEq(pool.lockedAtoms(), 1800e6);
        vm.warp(block.timestamp + 1 hours);
        _post(NVDA, 94e8);

        vm.expectRevert(abi.encodeWithSelector(NaryxTouchCover.NotResolved.selector, touchedWindow));
        cover.claim(touched);
        vm.warp(later.endHour + 300);
        cover.resolve(touchedWindow);
        cover.resolve(missedWindow);
        cover.resolve(voidWindow);
        assertEq(cover.claimable(touched), 1000e6);
        assertEq(cover.claimable(missed), 0);
        assertEq(cover.claimable(voided), 30e6);

        uint256 aliceBefore = usdc.balanceOf(alice);
        uint256 poolBefore = usdc.balanceOf(address(pool));
        vm.startPrank(bob);
        assertEq(cover.claim(touched), 1000e6);
        assertEq(cover.claim(missed), 0);
        assertEq(cover.claim(voided), 30e6);
        vm.stopPrank();
        assertEq(usdc.balanceOf(alice), aliceBefore + 1030e6);
        assertEq(usdc.balanceOf(address(pool)), poolBefore - 1030e6);
        assertEq(pool.lockedAtoms(), 0);
        assertEq(usdc.balanceOf(address(cover)), 0);

        vm.expectRevert(abi.encodeWithSelector(NaryxTouchCover.AlreadyClaimed.selector, touched));
        cover.claim(touched);
        vm.expectRevert(abi.encodeWithSelector(NaryxTouchCover.UnknownCover.selector, 99));
        cover.claim(99);
    }

    function testOwnerConfigurationIsBounded() public {
        vm.startPrank(owner);
        vm.expectRevert(NaryxTouchCover.InvalidConfiguration.selector);
        cover.setResolutionGrace(1 days + 1);
        vm.expectRevert(NaryxTouchCover.InvalidAddress.selector);
        cover.setQuoter(address(0));
        cover.setQuoter(bob);
        vm.stopPrank();
        _expectPurchaseRevert(
            _quote(alice, NVDA, DOWN, 90e8, 1000e6, 100e6, 1),
            abi.encodeWithSelector(NaryxTouchCover.InvalidSigner.selector, quoter)
        );
    }

    function testPoolOwnerWithdrawsOnlyFreeBalance() public {
        _buy(_quote(alice, NVDA, DOWN, 90e8, 1000e6, 100e6, 1));
        uint256 free = pool.freeAtoms();
        assertEq(free, 100_100e6 - 1000e6);
        vm.startPrank(owner);
        vm.expectRevert(abi.encodeWithSelector(NaryxUnderwriterPool.InsufficientFree.selector, free, free + 1));
        pool.withdraw(free + 1, owner);
        pool.withdraw(free, owner);
        vm.stopPrank();
        assertEq(usdc.balanceOf(address(pool)), 1000e6);
    }

    function testPurchaseRevertsOnceTheWindowHasAlreadyTouchedThisHour() public {
        NaryxTouchCover.Quote memory quote = _quote(alice, NVDA, DOWN, 90e8, 1000e6, 100e6, 1);
        (, bytes32 windowId) = _buy(quote);
        vm.warp(block.timestamp + 10 minutes);
        _post(NVDA, 89e8);
        vm.warp(block.timestamp + 5 minutes);
        _post(NVDA, 100e8);
        quote.nonce = 2;
        quote.expiry = uint64(block.timestamp + 60);
        _expectPurchaseRevert(quote, abi.encodeWithSelector(NaryxTouchCover.AlreadyTouched.selector, windowId));
    }

    function testPurchaseRevertsOnATouchInAnEarlierHourOfAPastStartedWindow() public {
        NaryxTouchCover.Quote memory quote = _quote(alice, NVDA, UP, 110e8, 1000e6, 100e6, 1);
        vm.warp(block.timestamp + 1);
        _post(NVDA, 111e8);
        vm.warp(block.timestamp + 1 hours);
        _post(NVDA, 100e8);
        quote.expiry = uint64(block.timestamp + 60);
        _expectPurchaseRevert(
            quote,
            abi.encodeWithSelector(
                NaryxTouchCover.AlreadyTouched.selector,
                cover.windowIdOf(NVDA, quote.startHour, quote.endHour, UP, 110e8)
            )
        );

        quote.levelE8 = 112e8;
        (uint256 coverId,) = _buy(quote);
        assertEq(coverId, 1);
    }

    function testPurchaseCountsAFutureSkewedPostInTheNextHour() public {
        uint64 nextHour = _hourStart() + 1 hours;
        vm.warp(nextHour - 10);
        _postAt(NVDA, 80e8, nextHour + 5);
        NaryxTouchCover.Quote memory quote = _quote(alice, NVDA, DOWN, 85e8, 1000e6, 100e6, 1);
        quote.startHour = nextHour;
        quote.endHour = nextHour + 2 hours;
        _expectPurchaseRevert(
            quote,
            abi.encodeWithSelector(
                NaryxTouchCover.AlreadyTouched.selector,
                cover.windowIdOf(NVDA, quote.startHour, quote.endHour, DOWN, 85e8)
            )
        );
    }

    /// A cover that sells never resolves Touched from posts that existed when it sold.
    function testFuzzPurchasedCoverNeverResolvesTouchedFromEarlierPosts(
        uint256[4] memory prices,
        uint256[4] memory gaps,
        uint256 levelE8,
        bool up
    ) public {
        uint64 start = _hourStart();
        for (uint256 i; i < 4; ++i) {
            vm.warp(block.timestamp + bound(gaps[i], 1, 50 minutes));
            _postAt(NVDA, bound(prices[i], 50e8, 150e8), block.timestamp + bound(gaps[i], 0, 30));
        }
        NaryxTouchCover.Quote memory quote =
            _quote(alice, NVDA, up ? UP : DOWN, bound(levelE8, 50e8, 150e8), 1000e6, 100e6, 1);
        quote.startHour = start;
        quote.endHour = start + 4 hours;
        vm.assume(block.timestamp < quote.endHour);
        bytes memory signature = _sign(quote);
        vm.prank(alice);
        try cover.purchase(quote, signature) returns (uint256, bytes32 windowId) {
            vm.warp(quote.endHour + 300);
            assertTrue(cover.resolve(windowId) != NaryxTouchCover.Outcome.Touched);
        } catch (bytes memory reason) {
            assertEq(bytes4(reason), NaryxTouchCover.AlreadyTouched.selector);
        }
    }
}
