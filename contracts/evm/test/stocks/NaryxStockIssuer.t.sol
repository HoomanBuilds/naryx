// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Ownable} from "openzeppelin-contracts/access/Ownable.sol";
import {NaryxPriceRelay} from "../../src/stocks/NaryxPriceRelay.sol";
import {NaryxStockIssuer} from "../../src/stocks/NaryxStockIssuer.sol";
import {NaryxStockToken} from "../../src/stocks/NaryxStockToken.sol";
import {StocksFixture} from "./StocksFixture.sol";

contract NaryxStockIssuerTest is StocksFixture {
    NaryxStockToken internal nvda;

    function setUp() public {
        _deploySuite();
        vm.prank(owner);
        nvda = issuer.list(NVDA, 100_000e6, 1_000_000e6);
        vm.prank(sessionKeeper);
        issuer.setSessionOpen(NVDA, true);
        _fund(alice, address(issuer), 1_000_000e6);
    }

    function testListCreatesAnIssuerOnlyToken() public view {
        assertEq(nvda.name(), "NVDA Naryx test stock");
        assertEq(nvda.symbol(), "NVDAt");
        assertEq(nvda.decimals(), 18);
        assertEq(nvda.issuer(), address(issuer));
        assertEq(address(issuer.tokenOf(NVDA)), address(nvda));
    }

    function testListAndTokenRejectUnauthorizedOrInvalid() public {
        vm.expectRevert(NaryxStockToken.UnauthorizedCaller.selector);
        nvda.mint(alice, 1);
        vm.expectRevert(NaryxStockToken.UnauthorizedCaller.selector);
        nvda.burn(alice, 0);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, address(this)));
        issuer.list(TSLA, 1, 1);

        vm.startPrank(owner);
        vm.expectRevert(abi.encodeWithSelector(NaryxStockIssuer.AlreadyListed.selector, NVDA));
        issuer.list(NVDA, 1, 1);
        vm.expectRevert(abi.encodeWithSelector(NaryxStockIssuer.InvalidSymbol.selector, bytes32(0)));
        issuer.list(bytes32(0), 1, 1);
        bytes32 gap = bytes32(bytes.concat("A", bytes1(0), "B"));
        vm.expectRevert(abi.encodeWithSelector(NaryxStockIssuer.InvalidSymbol.selector, gap));
        issuer.list(gap, 1, 1);
        vm.stopPrank();
    }

    function testBuyAndSellRoundDownAtMarkPlusSpread() public {
        vm.prank(alice);
        uint256 tokens = issuer.buy(NVDA, 1000e6, 0, bob);
        assertEq(tokens, 9_990_009_990_009_990_009);
        assertEq(nvda.balanceOf(bob), tokens);
        assertEq(issuer.listing(NVDA).reserveAtoms, 1000e6);
        assertEq(issuer.requiredReserve(NVDA), 999_001_000);
        assertEq(issuer.excessReserve(NVDA), 999_000);
        assertEq(issuer.netBoughtAtoms(NVDA, alice), 1000e6);

        vm.prank(bob);
        uint256 usdcOut = issuer.sell(NVDA, tokens, 0, bob);
        assertEq(usdcOut, 998_001_998);
        assertEq(usdc.balanceOf(bob), usdcOut);
        assertEq(nvda.totalSupply(), 0);
        assertEq(issuer.listing(NVDA).reserveAtoms, 1000e6 - usdcOut);
    }

    function testSpreadWidensWhenSessionClosedAndOnUtcWeekends() public {
        assertEq(issuer.currentSpreadBps(NVDA), 10);
        vm.expectRevert(NaryxStockIssuer.UnauthorizedCaller.selector);
        issuer.setSessionOpen(NVDA, false);
        vm.prank(sessionKeeper);
        issuer.setSessionOpen(NVDA, false);
        assertEq(issuer.currentSpreadBps(NVDA), 50);
        vm.prank(sessionKeeper);
        issuer.setSessionOpen(NVDA, true);

        uint256 saturday = WEDNESDAY_1400 + 3 days;
        uint256 mondayMidnight = WEDNESDAY_1400 + 5 days - 14 hours;
        vm.warp(saturday);
        assertEq(issuer.currentSpreadBps(NVDA), 50);
        vm.warp(mondayMidnight - 1);
        assertEq(issuer.currentSpreadBps(NVDA), 50);
        vm.warp(mondayMidnight);
        assertEq(issuer.currentSpreadBps(NVDA), 10);
    }

    function testSpreadConfigurationBounds() public {
        vm.startPrank(owner);
        vm.expectRevert(NaryxStockIssuer.InvalidConfiguration.selector);
        issuer.setSpreads(60, 50);
        vm.expectRevert(NaryxStockIssuer.InvalidConfiguration.selector);
        issuer.setSpreads(0, 1001);
        issuer.setSpreads(1000, 1000);
        vm.stopPrank();
        assertEq(issuer.currentSpreadBps(NVDA), 1000);
    }

    function testBuyEnforcesSlippageCapsAndFreshPrice() public {
        vm.startPrank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(
                NaryxStockIssuer.Slippage.selector, 9_990_009_990_009_990_009, 9_990_009_990_009_990_010
            )
        );
        issuer.buy(NVDA, 1000e6, 9_990_009_990_009_990_010, alice);
        vm.expectRevert(abi.encodeWithSelector(NaryxStockIssuer.WalletCapExceeded.selector, 100_000e6 + 1, 100_000e6));
        issuer.buy(NVDA, 100_000e6 + 1, 0, alice);
        issuer.buy(NVDA, 100_000e6, 0, alice);
        vm.expectRevert(NaryxStockIssuer.ZeroAmount.selector);
        issuer.buy(NVDA, 0, 0, alice);
        vm.stopPrank();

        vm.prank(owner);
        issuer.setCaps(NVDA, type(uint256).max, 150_000e6);
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(NaryxStockIssuer.NotionalCapExceeded.selector, 159_840_159_841, 150_000e6)
        );
        issuer.buy(NVDA, 60_000e6, 0, alice);

        vm.warp(block.timestamp + PRICE_AGE + 1);
        vm.prank(alice);
        vm.expectRevert();
        issuer.buy(NVDA, 1e6, 0, alice);
    }

    function testFullBackingBlocksBuysWhenShortAndLimitsWithdrawals() public {
        vm.prank(alice);
        uint256 tokens = issuer.buy(NVDA, 10_000e6, 0, alice);
        vm.warp(block.timestamp + 1);
        _post(NVDA, 2 * NVDA_PRICE);
        uint256 required = issuer.requiredReserve(NVDA);
        assertGt(required, 10_000e6);
        assertEq(issuer.excessReserve(NVDA), 0);

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(NaryxStockIssuer.Undercollateralized.selector, 10_001e6, 19_981_018_982));
        issuer.buy(NVDA, 1e6, 0, alice);

        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(NaryxStockIssuer.ExceedsExcess.selector, 0, 1));
        issuer.withdrawExcess(NVDA, 1, owner);

        vm.prank(alice);
        issuer.fundReserve(NVDA, required);
        uint256 excess = issuer.excessReserve(NVDA);
        assertEq(excess, 10_000e6 + required - required);
        vm.startPrank(owner);
        vm.expectRevert(abi.encodeWithSelector(NaryxStockIssuer.ExceedsExcess.selector, excess, excess + 1));
        issuer.withdrawExcess(NVDA, excess + 1, owner);
        issuer.withdrawExcess(NVDA, excess, owner);
        vm.stopPrank();
        assertEq(issuer.listing(NVDA).reserveAtoms, required);

        vm.prank(alice);
        issuer.sell(NVDA, tokens, 0, alice);
        assertGe(issuer.listing(NVDA).reserveAtoms, issuer.requiredReserve(NVDA));
    }

    function testFuzzBuyAndSellRoundTowardTheIssuer(uint256 usdcIn, uint256 priceE8, uint16 spreadBps) public {
        usdcIn = bound(usdcIn, 1, 100_000e6);
        priceE8 = bound(priceE8, 1, 1e14);
        spreadBps = uint16(bound(spreadBps, 0, 1000));
        vm.startPrank(owner);
        issuer.setSpreads(spreadBps, spreadBps);
        issuer.setCaps(NVDA, type(uint256).max, type(uint256).max);
        vm.stopPrank();
        vm.warp(block.timestamp + 1);
        _post(NVDA, priceE8);

        (uint256 tokens,,) = issuer.quoteBuy(NVDA, usdcIn);
        vm.assume(tokens > 0);
        uint256 unit = priceE8 * (10_000 + spreadBps);
        assertLe(tokens * unit, usdcIn * 1e24);
        assertGt((tokens + 1) * unit, usdcIn * 1e24);

        vm.prank(alice);
        issuer.buy(NVDA, usdcIn, tokens, alice);
        assertGe(issuer.listing(NVDA).reserveAtoms, issuer.requiredReserve(NVDA));
        (uint256 usdcOut,,) = issuer.quoteSell(NVDA, tokens);
        assertLe(usdcOut, usdcIn);
        assertLe(usdcOut * 1e24, tokens * priceE8 * (10_000 - spreadBps));
    }
}
