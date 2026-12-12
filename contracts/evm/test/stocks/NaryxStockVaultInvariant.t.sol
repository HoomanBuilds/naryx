// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Test} from "forge-std/Test.sol";
import {NaryxTestAsset} from "../../src/conformance/NaryxTestAsset.sol";
import {NaryxIsolatedPerp} from "../../src/stocks/NaryxIsolatedPerp.sol";
import {NaryxPriceRelay} from "../../src/stocks/NaryxPriceRelay.sol";
import {NaryxStockToken} from "../../src/stocks/NaryxStockToken.sol";
import {NaryxStockVault} from "../../src/stocks/NaryxStockVault.sol";
import {VaultFixture} from "./NaryxStockVault.t.sol";

contract VaultHandler is Test {
    NaryxStockVault internal immutable vault;
    NaryxStockToken internal immutable token;
    NaryxTestAsset internal immutable usdc;
    NaryxPriceRelay internal immutable relay;
    address internal immutable oracle;
    address internal immutable keeper;
    address internal immutable cover;
    address[3] public actors = [address(0xB1), address(0xB2), address(0xB3)];
    uint256[] public coverIds;
    uint256[] internal _loanIds;
    uint256 internal _nextCoverId = 1;

    constructor(NaryxStockVault vault_, NaryxStockToken token_, NaryxTestAsset usdc_, address oracle_) {
        vault = vault_;
        token = token_;
        usdc = usdc_;
        relay = vault_.relay();
        oracle = oracle_;
        keeper = vault_.keeper();
        cover = vault_.cover();
        usdc.mint(address(this), 1e15);
        usdc.approve(address(vault), type(uint256).max);
    }

    function coverCount() external view returns (uint256) {
        return coverIds.length;
    }

    function deposit(uint256 actorSeed, uint256 amount) external {
        address actor = actors[actorSeed % 3];
        uint256 balance = token.balanceOf(actor);
        if (balance < 1e16) return;
        amount = bound(amount, 1e16, balance);
        (uint256 navBefore, uint256 sharesBefore) = _state();
        vm.prank(actor);
        try vault.deposit(amount, 0) {
            _assertPerShareNotDown(navBefore, sharesBefore);
        } catch {}
    }

    function withdraw(uint256 actorSeed, uint256 fraction) external {
        address actor = actors[actorSeed % 3];
        uint256 shares = (vault.sharesOf(actor) - vault.pledgedOf(actor)) * bound(fraction, 1, 100) / 100;
        if (shares == 0) return;
        (uint256 navBefore, uint256 sharesBefore) = _state();
        vm.prank(actor);
        try vault.withdraw(shares, 0) {
            _assertPerShareNotDown(navBefore, sharesBefore);
        } catch {}
    }

    function fundBuffer(uint256 amount) external {
        vault.fundBuffer(bound(amount, 1, 100_000e6));
    }

    function movePrice(uint256 priceE8) external {
        vm.warp(block.timestamp + 1);
        NaryxPriceRelay.PriceUpdate[] memory updates = new NaryxPriceRelay.PriceUpdate[](1);
        updates[0] = NaryxPriceRelay.PriceUpdate("NVDA", uint64(bound(priceE8, 80e8, 125e8)), uint64(block.timestamp));
        vm.prank(oracle);
        relay.post(updates);
    }

    function underwrite(uint256 premium, uint256 lockAtoms) external {
        premium = bound(premium, 0, 50e6);
        lockAtoms = bound(lockAtoms, 1, 500e6);
        if (!vault.canUnderwrite(premium, lockAtoms)) return;
        uint256 coverId = _nextCoverId++;
        usdc.mint(cover, premium + 1);
        vm.startPrank(cover);
        usdc.transfer(address(vault), premium);
        vault.underwrite(coverId, premium, lockAtoms);
        vm.stopPrank();
        coverIds.push(coverId);
    }

    function settleCover(uint256 index, uint256 payoutSeed) external {
        if (coverIds.length == 0) return;
        index %= coverIds.length;
        uint256 coverId = coverIds[index];
        uint256 lock = vault.lockOf(coverId);
        vm.prank(cover);
        vault.settle(coverId, bound(payoutSeed, 0, lock));
        coverIds[index] = coverIds[coverIds.length - 1];
        coverIds.pop();
    }

    function hedge(bool open) external {
        vm.prank(keeper);
        if (open) {
            try vault.openHedge() {} catch {}
        } else {
            try vault.closeHedge() {} catch {}
        }
    }

    function marginOpen(uint256 actorSeed, uint256 fraction, bool long, uint256 leverageBps) external {
        address actor = actors[actorSeed % 3];
        uint256 pledged = (vault.sharesOf(actor) - vault.pledgedOf(actor)) * bound(fraction, 1, 100) / 100;
        if (pledged == 0) return;
        (uint256 navBefore, uint256 sharesBefore) = _state();
        vm.prank(actor);
        try vault.marginOpen(
            pledged,
            long ? NaryxIsolatedPerp.Side.Long : NaryxIsolatedPerp.Side.Short,
            bound(leverageBps, 10_000, 100_000)
        ) returns (
            uint256 loanId
        ) {
            _loanIds.push(loanId);
            _assertPerShareNotDown(navBefore, sharesBefore);
        } catch {}
    }

    function marginClose(uint256 index) external {
        if (_loanIds.length == 0) return;
        index %= _loanIds.length;
        uint256 loanId = _loanIds[index];
        (uint256 navBefore, uint256 sharesBefore) = _state();
        uint256 badDebtBefore = vault.badDebtAtoms();
        vm.prank(vault.getLoan(loanId).borrower);
        vault.marginClose(loanId);
        if (vault.badDebtAtoms() == badDebtBefore) _assertPerShareNotDown(navBefore, sharesBefore);
        _loanIds[index] = _loanIds[_loanIds.length - 1];
        _loanIds.pop();
    }

    function _state() internal view returns (uint256, uint256) {
        return (vault.nav(), vault.totalShares());
    }

    function _assertPerShareNotDown(uint256 navBefore, uint256 sharesBefore) internal view {
        (uint256 navAfter, uint256 sharesAfter) = _state();
        if (sharesBefore == 0 || sharesAfter == 0) return;
        assertGe(navAfter * sharesBefore, navBefore * sharesAfter, "NAV per share fell");
    }
}

contract NaryxStockVaultInvariantTest is VaultFixture {
    VaultHandler internal handler;

    function setUp() public {
        _deployVault();
        handler = new VaultHandler(vault, nvda, usdc, oracle);
        for (uint256 i; i < 3; ++i) {
            _giveTokens(handler.actors(i), 100_000e6);
        }
        vm.prank(owner);
        vault.configure(10_000_000e6, 50_000, 10, 2000, 8500, 300);
        targetContract(address(handler));
    }

    function invariant_claimsMatchAssetsAndBooksMatchBalances() public view {
        uint256 shares;
        uint256 claims;
        for (uint256 i; i < 3; ++i) {
            address actor = handler.actors(i);
            shares += vault.sharesOf(actor);
            claims += vault.claimOf(actor);
        }
        assertEq(shares, vault.totalShares());
        uint256 nav = vault.nav();
        if (shares > 0) {
            assertLe(claims, nav);
            assertLt(nav - claims, 3);
        }
        assertEq(usdc.balanceOf(address(vault)), vault.bufferAtoms() + vault.lockedAtoms());
        assertEq(nvda.balanceOf(address(vault)), vault.tokensHeld());
        uint256 locks;
        for (uint256 i; i < handler.coverCount(); ++i) {
            locks += vault.lockOf(handler.coverIds(i));
        }
        assertEq(locks, vault.lockedAtoms());
    }
}
