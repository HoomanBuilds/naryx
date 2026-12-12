// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {NaryxIsolatedPerp} from "../../src/stocks/NaryxIsolatedPerp.sol";
import {NaryxStockToken} from "../../src/stocks/NaryxStockToken.sol";
import {NaryxStockVault} from "../../src/stocks/NaryxStockVault.sol";
import {NaryxStockVaultRegistry} from "../../src/stocks/NaryxStockVaultRegistry.sol";
import {NaryxTouchCover} from "../../src/stocks/NaryxTouchCover.sol";
import {StocksFixture} from "./StocksFixture.sol";

abstract contract VaultFixture is StocksFixture {
    address internal keeper = makeAddr("keeper");
    NaryxStockToken internal nvda;
    NaryxStockVault internal vault;

    function _deployVault() internal {
        _deploySuite();
        vm.startPrank(owner);
        nvda = issuer.list(NVDA, type(uint256).max, type(uint256).max);
        issuer.setSpreads(0, 0);
        vm.stopPrank();
        _listPerp(NVDA, 100_000, 500, 10, 10_000);
        _fundLp(10_000_000e6);
        vault = new NaryxStockVault(owner, NVDA, usdc, issuer, perp, address(cover), keeper, 10_000_000e6);
        vm.prank(owner);
        cover.setSymbolUnderwriter(NVDA, vault);
    }

    function _giveTokens(address who, uint256 usdcAmount) internal {
        _fund(who, address(issuer), usdcAmount);
        vm.startPrank(who);
        issuer.buy(NVDA, usdcAmount, 0, who);
        nvda.approve(address(vault), type(uint256).max);
        usdc.approve(address(vault), type(uint256).max);
        vm.stopPrank();
    }

    function _fundBuffer(uint256 amount) internal {
        address funder = makeAddr("bufferFunder");
        _fund(funder, address(vault), amount);
        vm.prank(funder);
        vault.fundBuffer(amount);
    }

    function _move(uint256 priceE8) internal {
        vm.warp(block.timestamp + 1);
        _post(NVDA, priceE8);
    }
}

contract NaryxStockVaultTest is VaultFixture {
    function setUp() public {
        _deployVault();
        _giveTokens(alice, 100_000e6);
        _giveTokens(bob, 100_000e6);
    }

    function testDepositsMintOneSharePerAtomFirstThenAtNavRoundedDown() public {
        vm.prank(alice);
        assertEq(vault.deposit(10e18, 1000e6), 1000e6);
        _fundBuffer(100e6);
        assertEq(vault.nav(), 1100e6);
        vm.prank(bob);
        assertEq(vault.deposit(10e18, 0), 909_090_909);
        assertEq(vault.totalShares(), 1_909_090_909);
        assertEq(vault.tokensHeld(), 20e18);
        assertEq(vault.claimOf(alice), 1_100_000_000);
        assertEq(vault.claimOf(bob), 999_999_999);
    }

    function testDepositRejectsZeroSlippageAndCap() public {
        vm.startPrank(alice);
        vm.expectRevert(abi.encodeWithSelector(NaryxStockVault.InvalidAmount.selector));
        vault.deposit(0, 0);
        vm.expectRevert(abi.encodeWithSelector(NaryxStockVault.Slippage.selector, 0, 0));
        vault.deposit(1e9, 0);
        vm.expectRevert(abi.encodeWithSelector(NaryxStockVault.Slippage.selector, 1000e6, 1000e6 + 1));
        vault.deposit(10e18, 1000e6 + 1);
        vm.stopPrank();
        vm.prank(owner);
        vault.configure(999e6, 10_000, 10, 2000, 8500, 300);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(NaryxStockVault.DepositCapExceeded.selector, 1000e6, 999e6));
        vault.deposit(10e18, 0);
    }

    function testWithdrawPaysProRataTokensThenBufferThenExtraTokens() public {
        vm.prank(alice);
        vault.deposit(10e18, 0);
        _fundBuffer(300e6);
        vm.prank(owner);
        vault.configure(10_000_000e6, 50_000, 10, 2000, 8500, 300);
        vm.prank(keeper);
        vault.openHedge();
        assertEq(vault.bufferAtoms(), 99e6);
        assertEq(vault.nav(), 1000e6 + 99e6 + 199e6);

        vm.prank(alice);
        vm.expectRevert(NaryxStockVault.InsufficientLiquidity.selector);
        vault.withdraw(1000e6, 0);

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(NaryxStockVault.Slippage.selector, 649e6, 649e6 + 1));
        vault.withdraw(500e6, 649e6 + 1);
        vm.prank(alice);
        (uint256 tokensOut, uint256 usdcOut) = vault.withdraw(500e6, 649e6);
        assertEq(tokensOut, 5.5e18);
        assertEq(usdcOut, 99e6);
        assertEq(vault.bufferAtoms(), 0);
        assertEq(vault.tokensHeld(), 4.5e18);
    }

    function testWithdrawOnlyUnpledgedShares() public {
        vm.prank(alice);
        vault.deposit(10e18, 0);
        _fundBuffer(1000e6);
        vm.prank(alice);
        vault.marginOpen(500e6, NaryxIsolatedPerp.Side.Long, 20_000);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(NaryxStockVault.InsufficientShares.selector, 500e6, 500e6 + 1));
        vault.withdraw(500e6 + 1, 0);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(NaryxStockVault.InsufficientShares.selector, 0, 1));
        vault.withdraw(1, 0);
    }

    function testHedgeIsAShortSizedToHoldingsAndNavCarriesItsCloseValue() public {
        vm.prank(alice);
        vault.deposit(10e18, 0);
        _fundBuffer(2000e6);
        vm.expectRevert(NaryxStockVault.UnauthorizedCaller.selector);
        vault.openHedge();
        vm.prank(keeper);
        vm.expectRevert(NaryxStockVault.NoHedge.selector);
        vault.closeHedge();

        vm.prank(keeper);
        uint256 id = vault.openHedge();
        NaryxIsolatedPerp.Position memory hedge = perp.getPosition(id);
        assertEq(uint8(hedge.side), uint8(NaryxIsolatedPerp.Side.Short));
        assertEq(hedge.notional, 1000e6);
        assertEq(hedge.margin, 1000e6);
        vm.prank(keeper);
        vm.expectRevert(NaryxStockVault.HedgeOpen.selector);
        vault.openHedge();

        _move(110e8);
        NaryxStockVault.Nav memory nav = vault.navBreakdown();
        assertEq(nav.tokenValue, 1100e6);
        assertEq(nav.hedgeValue, perp.payoutAt(id, 110e8));
        assertEq(nav.hedgeValue, 1000e6 - 100e6 - 1e6);
        assertEq(nav.total, 1100e6 + 999e6 + 899e6);

        vm.prank(keeper);
        perp.close(id);
        assertEq(vault.nav(), nav.total);
        vm.prank(keeper);
        assertEq(vault.closeHedge(), 899e6);
        assertEq(vault.hedgePositionId(), 0);
        assertEq(vault.bufferAtoms(), 999e6 + 899e6);
        assertEq(usdc.balanceOf(address(vault)), vault.bufferAtoms());
    }

    function testFundingIsBoundedPerCallAndHourly() public {
        vm.prank(alice);
        vault.deposit(10e18, 0);
        _fundBuffer(2000e6);
        vm.expectRevert(NaryxStockVault.NoHedge.selector);
        vm.prank(keeper);
        vault.accrueFunding(1);
        vm.prank(keeper);
        vault.openHedge();
        _fund(keeper, address(vault), 10e6);

        vm.startPrank(keeper);
        uint256 nextAt = block.timestamp + 1 hours;
        vm.expectRevert(abi.encodeWithSelector(NaryxStockVault.FundingTooSoon.selector, nextAt));
        vault.accrueFunding(1);
        vm.warp(nextAt);
        _postAsOracle();
        vm.expectRevert(abi.encodeWithSelector(NaryxStockVault.FundingTooLarge.selector, 1e6 + 1, 1e6));
        vault.accrueFunding(1e6 + 1);
        vault.accrueFunding(1e6);
        assertEq(vault.bufferAtoms(), 999e6 + 1e6);
        vm.warp(block.timestamp + 1 hours);
        vault.accrueFunding(-1e6);
        vm.stopPrank();
        assertEq(vault.bufferAtoms(), 999e6);
        assertEq(usdc.balanceOf(keeper), 10e6);
    }

    function _postAsOracle() internal {
        vm.stopPrank();
        _post(NVDA, NVDA_PRICE);
        vm.startPrank(keeper);
    }

    function testUnderwritesCoversFromTheBufferAndPausesBelowTheFreeBufferFloor() public {
        vm.prank(alice);
        vault.deposit(10e18, 0);
        _fundBuffer(1000e6);
        _fund(bob, address(cover), 1000e6);

        NaryxTouchCover.Quote memory quote = _quote(bob, NVDA, NaryxTouchCover.Direction.Down, 95e8, 500e6, 50e6, 1);
        bytes memory signature = _sign(quote);
        vm.prank(bob);
        (uint256 coverId, bytes32 windowId) = cover.purchase(quote, signature);
        assertEq(vault.bufferAtoms(), 550e6);
        assertEq(vault.lockedAtoms(), 500e6);
        assertEq(vault.nav(), 2050e6);
        assertFalse(vault.canUnderwrite(10e6, 290e6));

        quote = _quote(bob, NVDA, NaryxTouchCover.Direction.Down, 95e8, 300e6, 10e6, 2);
        signature = _sign(quote);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(NaryxStockVault.UnderwritingPaused.selector, 260e6, 2060e6));
        cover.purchase(quote, signature);

        vm.warp(block.timestamp + 1 hours);
        _post(NVDA, 94e8);
        vm.warp(quote.endHour + 300);
        _post(NVDA, NVDA_PRICE);
        cover.resolve(windowId);
        cover.claim(coverId);
        assertEq(vault.lockedAtoms(), 0);
        assertEq(vault.bufferAtoms(), 550e6);
        assertEq(vault.nav(), 1550e6);
        assertEq(usdc.balanceOf(address(vault)), 550e6);

        vm.expectRevert(NaryxStockVault.UnauthorizedCaller.selector);
        vault.underwrite(9, 0, 1);
        vm.expectRevert(NaryxStockVault.UnauthorizedCaller.selector);
        vault.settle(coverId, 0);
    }

    function testMarginLoanWithinLtvRepaysFirstAndPaysProfitToBorrower() public {
        vm.prank(alice);
        vault.deposit(10e18, 0);
        _fundBuffer(1000e6);
        vm.prank(alice);
        uint256 loanId = vault.marginOpen(500e6, NaryxIsolatedPerp.Side.Long, 20_000);
        NaryxStockVault.Loan memory loan = vault.getLoan(loanId);
        assertEq(loan.principal, 850e6);
        NaryxIsolatedPerp.Position memory position = perp.getPosition(loan.positionId);
        assertEq(position.margin, 848_303_393);
        assertEq(position.owner, address(vault));
        assertEq(position.delegate, alice);
        assertEq(vault.pledgedOf(alice), 500e6);
        assertEq(vault.nav(), 2000e6);

        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(NaryxStockVault.PositionStillOpen.selector, loan.positionId));
        vault.marginSettle(loanId);
        vm.prank(bob);
        vm.expectRevert(NaryxStockVault.UnauthorizedCaller.selector);
        vault.marginClose(loanId);

        _move(110e8);
        uint256 before = usdc.balanceOf(alice);
        vm.prank(alice);
        vault.marginClose(loanId);
        assertEq(usdc.balanceOf(alice), before + 166_267_464);
        assertEq(vault.pledgedOf(alice), 0);
        assertEq(vault.loansOutstandingAtoms(), 0);
        assertEq(vault.bufferAtoms(), 1000e6);
        vm.expectRevert(abi.encodeWithSelector(NaryxStockVault.LoanNotOpen.selector, loanId));
        vault.marginSettle(loanId);
    }

    function testMarginShortfallBurnsPledgedSharesAtNavRoundedUp() public {
        vm.prank(alice);
        vault.deposit(10e18, 0);
        _fundBuffer(1000e6);
        vm.prank(alice);
        uint256 loanId = vault.marginOpen(500e6, NaryxIsolatedPerp.Side.Long, 100_000);
        uint256 positionId = vault.getLoan(loanId).positionId;
        _move(95e8);
        vm.prank(alice);
        perp.close(positionId);

        uint256 payout = perp.getPosition(positionId).payout;
        uint256 principal = vault.getLoan(loanId).principal;
        uint256 navFace = vault.nav();
        uint256 sharesBefore = vault.totalShares();
        uint256 expectedBurn = ((principal - payout) * sharesBefore + navFace - 1) / navFace;
        vm.prank(bob);
        vault.marginSettle(loanId);
        assertEq(vault.sharesOf(alice), 1000e6 - expectedBurn);
        assertEq(vault.totalShares(), sharesBefore - expectedBurn);
        assertEq(vault.badDebtAtoms(), 0);
        assertGe(vault.nav() * sharesBefore, navFace * vault.totalShares());
    }

    function testShortfallBeyondThePledgeIsBadDebt() public {
        vm.prank(alice);
        vault.deposit(10e18, 0);
        _fundBuffer(2000e6);
        vm.prank(alice);
        uint256 loanId = vault.marginOpen(600e6, NaryxIsolatedPerp.Side.Long, 100_000);
        uint256 principal = vault.getLoan(loanId).principal;
        _move(50e8);
        perp.liquidate(vault.getLoan(loanId).positionId);
        uint256 navFace = vault.nav();
        assertEq(navFace, 500e6 + 2000e6);
        vault.marginSettle(loanId);
        assertEq(vault.sharesOf(alice), 400e6);
        assertEq(vault.badDebtAtoms(), principal - 600e6 * navFace / 1000e6);
        assertEq(vault.nav(), navFace - principal);
    }

    function testConfigureAndRegistryBounds() public {
        vm.startPrank(owner);
        vm.expectRevert(NaryxStockVault.InvalidConfiguration.selector);
        vault.configure(1, 9999, 10, 2000, 8500, 300);
        vm.expectRevert(NaryxStockVault.InvalidConfiguration.selector);
        vault.configure(1, 50_001, 10, 2000, 8500, 300);
        vm.expectRevert(NaryxStockVault.InvalidConfiguration.selector);
        vault.configure(1, 10_000, 101, 2000, 8500, 300);
        vm.expectRevert(NaryxStockVault.InvalidConfiguration.selector);
        vault.configure(1, 10_000, 10, 2000, 9001, 300);

        NaryxStockVaultRegistry registry = new NaryxStockVaultRegistry(owner);
        registry.register(vault);
        vm.expectRevert(NaryxStockVaultRegistry.InvalidVault.selector);
        registry.register(vault);
        vm.stopPrank();
        assertEq(address(registry.vaultOf(NVDA)), address(vault));
    }
}
