// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Test} from "forge-std/Test.sol";
import {NaryxTestAsset} from "../../src/conformance/NaryxTestAsset.sol";
import {NaryxPriceRelay} from "../../src/stocks/NaryxPriceRelay.sol";
import {NaryxStockIssuer} from "../../src/stocks/NaryxStockIssuer.sol";
import {NaryxIsolatedPerp} from "../../src/stocks/NaryxIsolatedPerp.sol";
import {NaryxTouchCover} from "../../src/stocks/NaryxTouchCover.sol";
import {NaryxUnderwriterPool} from "../../src/stocks/NaryxUnderwriterPool.sol";
import {NaryxRefundRouter} from "../../src/stocks/NaryxRefundRouter.sol";

abstract contract StocksFixture is Test {
    bytes32 internal constant NVDA = "NVDA";
    bytes32 internal constant TSLA = "TSLA";
    /// Wednesday 2026-01-07 14:00:00 UTC.
    uint256 internal constant WEDNESDAY_1400 = 1_767_794_400;
    uint256 internal constant NVDA_PRICE = 100e8;
    uint256 internal constant PRICE_AGE = 120;

    address internal owner = makeAddr("owner");
    address internal oracle = makeAddr("oracle");
    address internal sessionKeeper = makeAddr("sessionKeeper");
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    uint256 internal quoterKey = 0xA11CE;
    address internal quoter;

    NaryxTestAsset internal usdc;
    NaryxPriceRelay internal relay;
    NaryxStockIssuer internal issuer;
    NaryxIsolatedPerp internal perp;
    NaryxTouchCover internal cover;
    NaryxUnderwriterPool internal pool;
    NaryxRefundRouter internal router;

    function _deploySuite() internal {
        vm.warp(WEDNESDAY_1400);
        quoter = vm.addr(quoterKey);
        usdc = new NaryxTestAsset("Naryx Test USDC", "tUSDC", 6, type(uint128).max);
        relay = new NaryxPriceRelay(owner, oracle);
        issuer = new NaryxStockIssuer(owner, usdc, relay, sessionKeeper, 10, 50, uint32(PRICE_AGE));
        perp = new NaryxIsolatedPerp(owner, usdc, relay);
        cover = new NaryxTouchCover(owner, usdc, relay, quoter, 300);
        pool = new NaryxUnderwriterPool(owner, usdc, address(cover));
        router = new NaryxRefundRouter(usdc, perp, cover);
        vm.prank(owner);
        cover.setDefaultUnderwriter(pool);
        _post(NVDA, NVDA_PRICE);
    }

    function _post(bytes32 symbol, uint256 priceE8) internal {
        _postAt(symbol, priceE8, block.timestamp);
    }

    function _postAt(bytes32 symbol, uint256 priceE8, uint256 publishTime) internal {
        NaryxPriceRelay.PriceUpdate[] memory updates = new NaryxPriceRelay.PriceUpdate[](1);
        updates[0] = NaryxPriceRelay.PriceUpdate(symbol, uint64(priceE8), uint64(publishTime));
        vm.prank(oracle);
        relay.post(updates);
    }

    function _fund(address who, address spender, uint256 amount) internal {
        usdc.mint(who, amount);
        vm.prank(who);
        usdc.approve(spender, type(uint256).max);
    }

    function _listPerp(bytes32 symbol, uint32 maxLev, uint16 mm, uint16 fee, uint32 maxProfit) internal {
        vm.prank(owner);
        perp.configureMarket(
            symbol,
            NaryxIsolatedPerp.MarketConfig({
                maxLeverageBps: maxLev,
                maintenanceBps: mm,
                takerFeeBps: fee,
                maxProfitBps: maxProfit,
                maxPriceAgeSeconds: uint32(PRICE_AGE),
                paused: false,
                openInterestCapAtoms: 1e15
            })
        );
    }

    function _fundLp(uint256 amount) internal {
        address lp = makeAddr("lp");
        _fund(lp, address(perp), amount);
        vm.prank(lp);
        perp.fundLiquidity(amount);
    }

    function _fundPool(uint256 amount) internal {
        address lp = makeAddr("poolFunder");
        _fund(lp, address(pool), amount);
        vm.prank(lp);
        pool.fund(amount);
    }

    function _hourStart() internal view returns (uint64) {
        return uint64(block.timestamp / 3600 * 3600);
    }

    function _quote(
        address buyer,
        bytes32 symbol,
        NaryxTouchCover.Direction direction,
        uint256 levelE8,
        uint256 payout,
        uint256 premium,
        uint256 nonce
    ) internal view returns (NaryxTouchCover.Quote memory) {
        uint64 start = _hourStart();
        return NaryxTouchCover.Quote({
            buyer: buyer,
            symbol: symbol,
            startHour: start,
            endHour: start + 4 hours,
            direction: direction,
            levelE8: uint64(levelE8),
            payoutAtoms: uint128(payout),
            premiumAtoms: uint128(premium),
            expiry: uint64(block.timestamp + 60),
            nonce: nonce
        });
    }

    function _sign(NaryxTouchCover.Quote memory quote) internal view returns (bytes memory) {
        return _signWith(quoterKey, quote);
    }

    function _signWith(uint256 key, NaryxTouchCover.Quote memory quote) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, this.digestOf(quote));
        return abi.encodePacked(r, s, v);
    }

    function digestOf(NaryxTouchCover.Quote calldata quote) external view returns (bytes32) {
        return cover.quoteDigest(quote);
    }
}
