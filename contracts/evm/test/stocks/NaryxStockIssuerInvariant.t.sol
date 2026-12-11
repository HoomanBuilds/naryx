// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Test} from "forge-std/Test.sol";
import {NaryxTestAsset} from "../../src/conformance/NaryxTestAsset.sol";
import {NaryxPriceRelay} from "../../src/stocks/NaryxPriceRelay.sol";
import {NaryxStockIssuer} from "../../src/stocks/NaryxStockIssuer.sol";
import {StocksFixture} from "./StocksFixture.sol";

contract IssuerHandler is Test {
    NaryxStockIssuer internal immutable issuer;
    NaryxPriceRelay internal immutable relay;
    NaryxTestAsset internal immutable usdc;
    address internal immutable oracle;
    address internal immutable owner;
    bytes32[2] internal symbols = [bytes32("NVDA"), bytes32("TSLA")];
    address[3] internal actors = [address(0xA1), address(0xA2), address(0xA3)];
    uint256 public topUps;

    constructor(
        NaryxStockIssuer issuer_,
        NaryxPriceRelay relay_,
        NaryxTestAsset usdc_,
        address oracle_,
        address owner_
    ) {
        issuer = issuer_;
        relay = relay_;
        usdc = usdc_;
        oracle = oracle_;
        owner = owner_;
        for (uint256 i; i < actors.length; ++i) {
            usdc.mint(actors[i], 1e15);
            vm.prank(actors[i]);
            usdc.approve(address(issuer), type(uint256).max);
        }
        usdc.mint(owner, 1e15);
        vm.prank(owner);
        usdc.approve(address(issuer), type(uint256).max);
    }

    function buy(uint256 actorSeed, uint256 symbolSeed, uint256 usdcIn) external {
        bytes32 symbol = symbols[symbolSeed % 2];
        address actor = actors[actorSeed % 3];
        usdcIn = bound(usdcIn, 1, 50_000e6);
        int256 surplusBefore = _surplus(symbol);
        vm.prank(actor);
        try issuer.buy(symbol, usdcIn, 0, actor) {
            assertGe(_surplus(symbol), surplusBefore, "buy reduced surplus");
        } catch {}
    }

    function sell(uint256 actorSeed, uint256 symbolSeed, uint256 fraction) external {
        bytes32 symbol = symbols[symbolSeed % 2];
        address actor = actors[actorSeed % 3];
        uint256 balance = issuer.tokenOf(symbol).balanceOf(actor);
        uint256 tokensIn = balance * bound(fraction, 1, 100) / 100;
        if (tokensIn == 0) return;
        int256 surplusBefore = _surplus(symbol);
        vm.prank(actor);
        try issuer.sell(symbol, tokensIn, 0, actor) {
            assertGe(_surplus(symbol), surplusBefore, "sell reduced surplus");
        } catch {}
    }

    /// Price moves can outrun a reserve; the owner tops it up, as I4 obliges, before anything else happens.
    function movePrice(uint256 symbolSeed, uint256 priceE8) external {
        bytes32 symbol = symbols[symbolSeed % 2];
        priceE8 = bound(priceE8, 1e8, 1000e8);
        vm.warp(block.timestamp + 1);
        NaryxPriceRelay.PriceUpdate[] memory updates = new NaryxPriceRelay.PriceUpdate[](2);
        (uint256 other,) = relay.latest(symbols[(symbolSeed + 1) % 2], 1 days);
        updates[0] = NaryxPriceRelay.PriceUpdate(symbol, uint64(priceE8), uint64(block.timestamp));
        updates[1] = NaryxPriceRelay.PriceUpdate(symbols[(symbolSeed + 1) % 2], uint64(other), uint64(block.timestamp));
        vm.prank(oracle);
        relay.post(updates);
        for (uint256 i; i < 2; ++i) {
            int256 surplus = _surplus(symbols[i]);
            if (surplus < 0) {
                vm.prank(owner);
                issuer.fundReserve(symbols[i], uint256(-surplus));
                topUps += uint256(-surplus);
            }
        }
    }

    function _surplus(bytes32 symbol) internal view returns (int256) {
        return int256(issuer.listing(symbol).reserveAtoms) - int256(issuer.requiredReserve(symbol));
    }
}

contract NaryxStockIssuerInvariantTest is StocksFixture {
    IssuerHandler internal handler;

    function setUp() public {
        _deploySuite();
        vm.startPrank(owner);
        issuer.list(NVDA, 1_000_000e6, 1_000_000e6);
        issuer.list(TSLA, 1_000_000e6, 1_000_000e6);
        vm.stopPrank();
        _post(TSLA, 250e8);
        handler = new IssuerHandler(issuer, relay, usdc, oracle, owner);
        targetContract(address(handler));
    }

    function invariant_reserveCoversOutstandingAtMark() public view {
        bytes32[2] memory symbols = [NVDA, TSLA];
        uint256 reserves;
        for (uint256 i; i < 2; ++i) {
            uint256 reserve = issuer.listing(symbols[i]).reserveAtoms;
            assertGe(reserve, issuer.requiredReserve(symbols[i]));
            reserves += reserve;
        }
        assertEq(usdc.balanceOf(address(issuer)), reserves);
    }
}
