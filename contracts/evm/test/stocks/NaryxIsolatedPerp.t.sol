// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Ownable} from "openzeppelin-contracts/access/Ownable.sol";
import {NaryxPriceRelay} from "../../src/stocks/NaryxPriceRelay.sol";
import {NaryxIsolatedPerp} from "../../src/stocks/NaryxIsolatedPerp.sol";
import {StocksFixture} from "./StocksFixture.sol";

contract NaryxIsolatedPerpTest is StocksFixture {
    NaryxIsolatedPerp.Side internal constant LONG = NaryxIsolatedPerp.Side.Long;
    NaryxIsolatedPerp.Side internal constant SHORT = NaryxIsolatedPerp.Side.Short;

    function setUp() public {
        _deploySuite();
        _listPerp(NVDA, 100_000, 500, 10, 10_000);
        _fundLp(1_000_000e6);
        _fund(alice, address(perp), 1_000_000e6);
    }

    function _config() internal pure returns (NaryxIsolatedPerp.MarketConfig memory) {
        return NaryxIsolatedPerp.MarketConfig({
            maxLeverageBps: 100_000,
            maintenanceBps: 500,
            takerFeeBps: 10,
            maxProfitBps: 10_000,
            maxPriceAgeSeconds: 120,
            paused: false,
            openInterestCapAtoms: 1e12
        });
    }

    function _expectInvalid(NaryxIsolatedPerp.MarketConfig memory config) internal {
        vm.prank(owner);
        vm.expectRevert(NaryxIsolatedPerp.InvalidConfiguration.selector);
        perp.configureMarket(TSLA, config);
    }

    function _openLong(uint256 margin, uint256 leverageBps) internal returns (uint256) {
        vm.prank(alice);
        return perp.open(NVDA, LONG, margin, leverageBps, alice, bob);
    }

    function _move(uint256 priceE8) internal {
        vm.warp(block.timestamp + 1);
        _post(NVDA, priceE8);
    }

    function _assertConserved() internal view {
        assertEq(usdc.balanceOf(address(perp)), perp.lpBalance() + perp.totalMargin());
        assertGe(perp.lpBalance(), perp.lockedProfit());
    }

    function testConfigureMarketEnforcesRiskBounds() public {
        NaryxIsolatedPerp.MarketConfig memory config = _config();
        config.maxLeverageBps = 9999;
        _expectInvalid(config);
        config = _config();
        config.maxLeverageBps = 1_000_001;
        _expectInvalid(config);
        config = _config();
        config.maintenanceBps = 0;
        _expectInvalid(config);
        config = _config();
        config.maintenanceBps = 5000;
        config.maxLeverageBps = 10_000;
        _expectInvalid(config);
        config = _config();
        config.maintenanceBps = 100;
        config.maxLeverageBps = 1_000_000;
        _expectInvalid(config);
        config = _config();
        config.takerFeeBps = 101;
        _expectInvalid(config);
        config = _config();
        config.maxProfitBps = 0;
        _expectInvalid(config);
        config = _config();
        config.maxProfitBps = 100_001;
        _expectInvalid(config);
        config = _config();
        config.maxPriceAgeSeconds = 0;
        _expectInvalid(config);

        config = _config();
        config.maintenanceBps = 99;
        config.maxLeverageBps = 1_000_000;
        config.takerFeeBps = 100;
        config.maxProfitBps = 100_000;
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, address(this)));
        perp.configureMarket(TSLA, config);
        vm.prank(owner);
        perp.configureMarket(TSLA, config);
        assertTrue(perp.getMarket(TSLA).listed);
    }

    function testOpenLocksMarginAndMaxProfitAndChargesFeeRoundedUp() public {
        uint256 margin = 1000e6 + 1;
        uint256 id = _openLong(margin, 33_333);
        NaryxIsolatedPerp.Position memory position = perp.getPosition(id);
        assertEq(position.notional, 3_333_300_003);
        assertEq(position.maxProfit, 3_333_300_003);
        assertEq(position.entryPriceE8, NVDA_PRICE);
        assertEq(position.owner, alice);
        assertEq(position.delegate, bob);
        assertEq(usdc.balanceOf(alice), 1_000_000e6 - margin - 3_333_301);
        assertEq(perp.lpBalance(), 1_000_000e6 + 3_333_301);
        assertEq(perp.lockedProfit(), 3_333_300_003);
        assertEq(perp.totalMargin(), margin);
        assertEq(perp.getMarket(NVDA).openInterestAtoms, 3_333_300_003);
        assertEq(perp.positionsOf(alice, 0, 10)[0], id);
        assertEq(perp.positionsOf(alice, 1, 10).length, 0);
        _assertConserved();
    }

    function testOpenRejectsOutOfBoundsRequests() public {
        vm.startPrank(alice);
        vm.expectRevert(abi.encodeWithSelector(NaryxIsolatedPerp.MarketNotListed.selector, TSLA));
        perp.open(TSLA, LONG, 1e6, 10_000, alice, bob);
        vm.expectRevert(NaryxIsolatedPerp.InvalidAddress.selector);
        perp.open(NVDA, LONG, 1e6, 10_000, address(0), bob);
        vm.expectRevert(abi.encodeWithSelector(NaryxIsolatedPerp.InvalidLeverage.selector, 9999));
        perp.open(NVDA, LONG, 1e6, 9999, alice, bob);
        vm.expectRevert(abi.encodeWithSelector(NaryxIsolatedPerp.InvalidLeverage.selector, 100_001));
        perp.open(NVDA, LONG, 1e6, 100_001, alice, bob);
        vm.expectRevert(NaryxIsolatedPerp.InvalidAmount.selector);
        perp.open(NVDA, LONG, 0, 10_000, alice, bob);
        vm.expectRevert(
            abi.encodeWithSelector(NaryxIsolatedPerp.InsufficientLiquidity.selector, 1_000_000e6, 1_000_010e6)
        );
        perp.open(NVDA, LONG, 100_001e6, 100_000, alice, bob);
        vm.stopPrank();

        NaryxIsolatedPerp.MarketConfig memory config = _config();
        config.openInterestCapAtoms = 10e6;
        vm.prank(owner);
        perp.configureMarket(NVDA, config);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(NaryxIsolatedPerp.OpenInterestCapExceeded.selector, 10e6 + 10, 10e6));
        perp.open(NVDA, LONG, 1e6 + 1, 100_000, alice, bob);

        config.paused = true;
        vm.prank(owner);
        perp.configureMarket(NVDA, config);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(NaryxIsolatedPerp.MarketPaused.selector, NVDA));
        perp.open(NVDA, LONG, 1e6, 10_000, alice, bob);

        config = _config();
        config.maintenanceBps = 4999;
        config.maxLeverageBps = 20_000;
        vm.prank(owner);
        perp.configureMarket(NVDA, config);
        vm.prank(alice);
        vm.expectRevert(NaryxIsolatedPerp.LiquidatableAtOpen.selector);
        perp.open(NVDA, LONG, 1, 20_000, alice, bob);

        vm.warp(block.timestamp + 121);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(NaryxPriceRelay.StalePrice.selector, NVDA, block.timestamp - 121, 120));
        perp.open(NVDA, LONG, 1e6, 10_000, alice, bob);
    }

    function testOwnerOrDelegateClosesAndOwnerIsPaidEvenWhilePaused() public {
        uint256 id = _openLong(1000e6, 50_000);
        _move(110e8);
        assertEq(perp.pnl(id, 110e8), 500e6);
        assertEq(perp.payoutAt(id, 110e8), 1495e6);

        NaryxIsolatedPerp.MarketConfig memory config = _config();
        config.paused = true;
        vm.prank(owner);
        perp.configureMarket(NVDA, config);

        vm.expectRevert(NaryxIsolatedPerp.UnauthorizedCaller.selector);
        perp.close(id);
        uint256 before = usdc.balanceOf(alice);
        vm.prank(bob);
        assertEq(perp.close(id), 1495e6);
        assertEq(usdc.balanceOf(alice), before + 1495e6);
        assertEq(usdc.balanceOf(bob), 0);
        assertEq(perp.lpBalance(), 1_000_000e6 + 5e6 + 1000e6 - 1495e6);
        assertEq(perp.lockedProfit(), 0);
        assertEq(perp.getMarket(NVDA).openInterestAtoms, 0);
        assertEq(uint8(perp.getPosition(id).status), uint8(NaryxIsolatedPerp.Status.Closed));
        assertEq(perp.getPosition(id).payout, 1495e6);
        _assertConserved();

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(NaryxIsolatedPerp.PositionNotOpen.selector, id));
        perp.close(id);
    }

    function testPayoutClampsBetweenZeroAndMarginPlusMaxProfit() public {
        NaryxIsolatedPerp.MarketConfig memory config = _config();
        config.maxProfitBps = 1000;
        vm.prank(owner);
        perp.configureMarket(NVDA, config);
        uint256 id = _openLong(1000e6, 50_000);
        assertEq(perp.getPosition(id).maxProfit, 500e6);
        assertEq(perp.payoutAt(id, 200e8), 1500e6);
        assertEq(perp.payoutAt(id, 80e8), 0);
        assertEq(perp.payoutAt(id, 1), 0);

        _move(200e8);
        vm.prank(alice);
        assertEq(perp.close(id), 1500e6);
        _assertConserved();
    }

    function testAnyoneLiquidatesAtMaintenanceAndOwnerGetsTheRemainder() public {
        uint256 id = _openLong(1000e6, 50_000);
        assertEq(perp.liquidationPrice(id), 85e8 + 1);
        _move(85e8 + 2);
        assertEq(perp.equity(id, 85e8 + 2), 250e6 + 1);
        vm.expectRevert(abi.encodeWithSelector(NaryxIsolatedPerp.NotLiquidatable.selector, id));
        perp.liquidate(id);
        _move(85e8 + 1);
        assertTrue(perp.isLiquidatable(id, 85e8 + 1));
        assertEq(perp.equity(id, 85e8 + 1), 250e6);
        uint256 before = usdc.balanceOf(alice);
        vm.prank(bob);
        perp.liquidate(id);
        assertEq(usdc.balanceOf(alice), before + 245e6);
        assertEq(uint8(perp.getPosition(id).status), uint8(NaryxIsolatedPerp.Status.Liquidated));
        assertFalse(perp.isLiquidatable(id, 1));
        _assertConserved();
    }

    function testOwnerWithdrawsOnlyUnlockedLiquidity() public {
        _openLong(1000e6, 100_000);
        uint256 free = perp.freeLiquidity();
        assertEq(free, 1_000_000e6 + 10e6 - 10_000e6);
        vm.startPrank(owner);
        vm.expectRevert(abi.encodeWithSelector(NaryxIsolatedPerp.InsufficientLiquidity.selector, free, free + 1));
        perp.withdrawLiquidity(free + 1, owner);
        perp.withdrawLiquidity(free, owner);
        vm.stopPrank();
        assertEq(perp.freeLiquidity(), 0);
        _assertConserved();
    }

    function testFuzzPnlFloorsTowardNegativeInfinity(uint256 notional, uint256 entry, uint256 price, bool long)
        public
        view
    {
        notional = bound(notional, 1, 1e15);
        entry = bound(entry, 1, type(uint64).max);
        price = bound(price, 1, type(uint64).max);
        NaryxIsolatedPerp.Side side = long ? LONG : SHORT;
        int256 pnl = perp.pnlAt(notional, entry, side, price);
        int256 exact = int256(notional) * (long ? int256(price) - int256(entry) : int256(entry) - int256(price));
        assertLe(pnl * int256(entry), exact);
        assertGt((pnl + 1) * int256(entry), exact);
    }

    function testFuzzLiquidationPriceIsTheExactBoundary(uint256 margin, uint256 leverageBps, uint256 entry, bool long)
        public
    {
        margin = bound(margin, 1e6, 10_000e6);
        leverageBps = bound(leverageBps, 10_000, 100_000);
        entry = bound(entry, 1e6, 1e13);
        _move(entry);
        vm.prank(alice);
        uint256 id = perp.open(NVDA, long ? LONG : SHORT, margin, leverageBps, alice, bob);
        uint256 liquidation = perp.liquidationPrice(id);
        assertFalse(perp.isLiquidatable(id, long ? liquidation + 1 : liquidation - 1));
        if (liquidation > 0) assertTrue(perp.isLiquidatable(id, liquidation));
    }

    function testClearsLevelRequiresTheLosingSideOfEntry() public view {
        assertFalse(perp.liquidationClearsLevel(1000e6, 5000e6, 100e8, 500, LONG, 100e8));
        assertFalse(perp.liquidationClearsLevel(1000e6, 5000e6, 100e8, 500, SHORT, 100e8));
        assertFalse(perp.liquidationClearsLevel(1000e6, 5000e6, 100e8, 500, LONG, 101e8));
        assertFalse(perp.liquidationClearsLevel(1000e6, 5000e6, 100e8, 500, SHORT, 99e8));
        assertTrue(perp.liquidationClearsLevel(1000e6, 5000e6, 100e8, 500, LONG, 85e8 + 1));
        assertFalse(perp.liquidationClearsLevel(1000e6, 5000e6, 100e8, 500, LONG, 85e8));
        assertTrue(perp.liquidationClearsLevel(1000e6, 5000e6, 100e8, 500, SHORT, 115e8 - 1));
        assertFalse(perp.liquidationClearsLevel(1000e6, 5000e6, 100e8, 500, SHORT, 115e8));
    }

    /// I2 exhaustively on a small lattice: when the check passes, no price strictly safer than the level, up to and
    /// including entry, is liquidatable.
    function testGridClearedLevelLeavesNoLiquidatingPriceBeforeIt() public view {
        uint256 entry = 60;
        uint16[3] memory maintenance = [uint16(1), 500, 4999];
        uint256[4] memory margins = [uint256(1), 7, 100, 1000];
        uint256[4] memory leverages = [uint256(10_000), 15_000, 20_001, 99_999];
        for (uint256 m; m < 3; ++m) {
            for (uint256 g; g < 4; ++g) {
                for (uint256 l; l < 4; ++l) {
                    if (uint256(maintenance[m]) * leverages[l] >= 1e8) continue;
                    uint256 notional = margins[g] * leverages[l] / 10_000;
                    _assertGrid(margins[g], notional, entry, maintenance[m]);
                }
            }
        }
    }

    function _assertGrid(uint256 margin, uint256 notional, uint256 entry, uint256 mm) internal view {
        for (uint256 level = 1; level <= 2 * entry; ++level) {
            if (perp.liquidationClearsLevel(margin, notional, entry, mm, LONG, level)) {
                for (uint256 price = level + 1; price <= entry; ++price) {
                    assertFalse(perp.isLiquidatableAt(margin, notional, entry, mm, LONG, price));
                }
            }
            if (perp.liquidationClearsLevel(margin, notional, entry, mm, SHORT, level)) {
                for (uint256 price = entry; price < level; ++price) {
                    assertFalse(perp.isLiquidatableAt(margin, notional, entry, mm, SHORT, price));
                }
            }
        }
    }

    function testFuzzClearedLevelLeavesNoLiquidatingPriceBeforeIt(
        uint256 margin,
        uint256 leverageBps,
        uint256 mm,
        uint256 entry,
        uint256 level,
        uint256 price,
        bool long
    ) public view {
        mm = bound(mm, 1, 4999);
        leverageBps = bound(leverageBps, 10_000, (1e8 - 1) / mm);
        margin = bound(margin, 1, 1e13);
        uint256 notional = margin * leverageBps / 10_000;
        entry = bound(entry, 2, type(uint64).max - 1);
        NaryxIsolatedPerp.Side side = long ? LONG : SHORT;
        level = long ? bound(level, 1, entry - 1) : bound(level, entry + 1, type(uint64).max);
        bool clears = perp.liquidationClearsLevel(margin, notional, entry, mm, side, level);
        uint256 boundary = perp.liquidationPriceAt(margin, notional, entry, mm, side);
        assertEq(clears, long ? level >= boundary : level <= boundary);
        vm.assume(clears);
        price = long ? bound(price, level + 1, entry) : bound(price, entry, level - 1);
        assertFalse(perp.isLiquidatableAt(margin, notional, entry, mm, side, price));
    }

    function testFuzzOpenCloseConservesPoolAccounting(uint256[4] memory margins, uint256[4] memory prices) public {
        uint256[4] memory ids;
        for (uint256 i; i < 4; ++i) {
            vm.prank(alice);
            ids[i] = perp.open(
                NVDA, i % 2 == 0 ? LONG : SHORT, bound(margins[i], 1e6, 10_000e6), 10_000 + i * 30_000, alice, bob
            );
        }
        _assertConserved();
        for (uint256 i; i < 4; ++i) {
            _move(bound(prices[i], 1, 1000e8));
            if (perp.isLiquidatable(ids[i], bound(prices[i], 1, 1000e8))) {
                perp.liquidate(ids[i]);
            } else {
                vm.prank(alice);
                perp.close(ids[i]);
            }
            _assertConserved();
        }
        assertEq(perp.totalMargin(), 0);
        assertEq(perp.lockedProfit(), 0);
        assertEq(usdc.balanceOf(address(perp)), perp.lpBalance());
    }
}
