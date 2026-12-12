// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Script} from "forge-std/Script.sol";
import {NaryxTestAsset} from "../src/conformance/NaryxTestAsset.sol";
import {NaryxPriceRelay} from "../src/stocks/NaryxPriceRelay.sol";
import {NaryxStockIssuer} from "../src/stocks/NaryxStockIssuer.sol";
import {NaryxIsolatedPerp} from "../src/stocks/NaryxIsolatedPerp.sol";
import {NaryxTouchCover} from "../src/stocks/NaryxTouchCover.sol";
import {NaryxUnderwriterPool} from "../src/stocks/NaryxUnderwriterPool.sol";
import {NaryxRefundRouter} from "../src/stocks/NaryxRefundRouter.sol";
import {NaryxStockVault} from "../src/stocks/NaryxStockVault.sol";
import {NaryxStockVaultRegistry} from "../src/stocks/NaryxStockVaultRegistry.sol";

/// @notice Deploys and seeds the whole stocks suite on a local chain only, and records the addresses in
/// deployments/local/stocks.json. The oracle and session authority is the second default Anvil account and the cover
/// quoter the third; both are public development accounts. Each vault is seeded by a deployer deposit before its
/// buffer is funded, so the seed buffer belongs to the deployer's shares rather than to the first outside depositor.
contract DeployLocalStockMarkets is Script {
    address internal constant ORACLE = 0x70997970C51812dc3A010C7d01b50e0d17dc79C8;
    address internal constant QUOTER = 0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC;
    uint32 internal constant PRICE_AGE_SECONDS = 300;
    string internal constant OUTPUT = "../../deployments/local/stocks.json";

    struct Asset {
        bytes32 symbol;
        uint64 priceE8;
        uint32 maxLeverageBps;
        uint16 maintenanceBps;
    }

    struct Suite {
        NaryxTestAsset usdc;
        NaryxPriceRelay relay;
        NaryxStockIssuer issuer;
        NaryxIsolatedPerp perp;
        NaryxTouchCover cover;
        NaryxUnderwriterPool pool;
        NaryxRefundRouter router;
        NaryxStockVaultRegistry registry;
    }

    error LocalChainOnly(uint256 chainId);

    function assets() public pure returns (Asset[12] memory) {
        return [
            Asset("NVDA", 180e8, 100_000, 500),
            Asset("TSLA", 400e8, 100_000, 500),
            Asset("AAPL", 230e8, 100_000, 500),
            Asset("MSFT", 500e8, 100_000, 500),
            Asset("AMZN", 220e8, 100_000, 500),
            Asset("META", 700e8, 100_000, 500),
            Asset("GOOGL", 250e8, 100_000, 500),
            Asset("SPY", 650e8, 100_000, 500),
            Asset("QQQ", 580e8, 100_000, 500),
            Asset("GOLD", 3400e8, 200_000, 250),
            Asset("WTIOIL", 65e8, 200_000, 250),
            Asset("EURUSD", 1.17e8, 500_000, 100)
        ];
    }

    function run() external returns (Suite memory suite) {
        if (block.chainid != 31_337 && block.chainid != 31_338) revert LocalChainOnly(block.chainid);
        Asset[12] memory list = assets();
        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();
        suite = _deployCore(deployer);
        _seedPrices(suite, list);
        _configureMarkets(suite, deployer, list);
        suite.relay.setAuthority(ORACLE);
        suite.issuer.setSessionAuthority(ORACLE);
        vm.stopBroadcast();
        _record(suite, list);
    }

    function _deployCore(address deployer) internal returns (Suite memory suite) {
        suite.usdc = new NaryxTestAsset("Naryx Test USDC", "tUSDC", 6, type(uint128).max);
        suite.relay = new NaryxPriceRelay(deployer, deployer);
        suite.issuer = new NaryxStockIssuer(deployer, suite.usdc, suite.relay, deployer, 10, 50, PRICE_AGE_SECONDS);
        suite.perp = new NaryxIsolatedPerp(deployer, suite.usdc, suite.relay);
        suite.cover = new NaryxTouchCover(deployer, suite.usdc, suite.relay, QUOTER, 300);
        suite.pool = new NaryxUnderwriterPool(deployer, suite.usdc, address(suite.cover));
        suite.router = new NaryxRefundRouter(suite.usdc, suite.perp, suite.cover);
        suite.registry = new NaryxStockVaultRegistry(deployer);
        suite.cover.setDefaultUnderwriter(suite.pool);

        suite.usdc.mint(deployer, 50_000_000e6);
        suite.usdc.approve(address(suite.perp), type(uint256).max);
        suite.usdc.approve(address(suite.pool), type(uint256).max);
        suite.usdc.approve(address(suite.issuer), type(uint256).max);
        suite.perp.fundLiquidity(10_000_000e6);
        suite.pool.fund(1_000_000e6);
    }

    function _seedPrices(Suite memory suite, Asset[12] memory list) internal {
        NaryxPriceRelay.PriceUpdate[] memory updates = new NaryxPriceRelay.PriceUpdate[](list.length);
        for (uint256 i; i < list.length; ++i) {
            updates[i] = NaryxPriceRelay.PriceUpdate(list[i].symbol, list[i].priceE8, uint64(block.timestamp));
        }
        suite.relay.post(updates);
    }

    function _configureMarkets(Suite memory suite, address deployer, Asset[12] memory list) internal {
        for (uint256 i; i < list.length; ++i) {
            Asset memory asset = list[i];
            suite.perp
                .configureMarket(
                    asset.symbol,
                    NaryxIsolatedPerp.MarketConfig({
                        maxLeverageBps: asset.maxLeverageBps,
                        maintenanceBps: asset.maintenanceBps,
                        takerFeeBps: 10,
                        maxProfitBps: 10_000,
                        maxPriceAgeSeconds: PRICE_AGE_SECONDS,
                        paused: false,
                        openInterestCapAtoms: 5_000_000e6
                    })
                );
            suite.issuer.list(asset.symbol, 100_000e6, 1_000_000e6);
            suite.issuer.setSessionOpen(asset.symbol, true);
            suite.issuer.fundReserve(asset.symbol, 100_000e6);

            NaryxStockVault vault = new NaryxStockVault(
                deployer,
                asset.symbol,
                suite.usdc,
                suite.issuer,
                suite.perp,
                address(suite.cover),
                deployer,
                5_000_000e6
            );
            uint256 seedTokens = suite.issuer.buy(asset.symbol, 10_000e6, 0, deployer);
            suite.issuer.tokenOf(asset.symbol).approve(address(vault), seedTokens);
            vault.deposit(seedTokens, 1);
            suite.usdc.approve(address(vault), type(uint256).max);
            vault.fundBuffer(50_000e6);
            suite.registry.register(vault);
            suite.cover.setSymbolUnderwriter(asset.symbol, vault);
        }
    }

    function _record(Suite memory suite, Asset[12] memory list) internal {
        string memory tokens = "tokens";
        string memory vaults = "vaults";
        string memory tokensJson;
        string memory vaultsJson;
        for (uint256 i; i < list.length; ++i) {
            string memory name = _name(list[i].symbol);
            tokensJson = vm.serializeAddress(tokens, name, address(suite.issuer.tokenOf(list[i].symbol)));
            vaultsJson = vm.serializeAddress(vaults, name, address(suite.registry.vaultOf(list[i].symbol)));
        }
        string memory root = "stocks";
        vm.serializeUint(root, "chainId", block.chainid);
        vm.serializeAddress(root, "usdc", address(suite.usdc));
        vm.serializeAddress(root, "priceRelay", address(suite.relay));
        vm.serializeAddress(root, "stockIssuer", address(suite.issuer));
        vm.serializeAddress(root, "isolatedPerp", address(suite.perp));
        vm.serializeAddress(root, "touchCover", address(suite.cover));
        vm.serializeAddress(root, "underwriterPool", address(suite.pool));
        vm.serializeAddress(root, "refundRouter", address(suite.router));
        vm.serializeAddress(root, "vaultRegistry", address(suite.registry));
        vm.serializeAddress(root, "oracleAuthority", ORACLE);
        vm.serializeAddress(root, "quoter", QUOTER);
        vm.serializeString(root, "tokens", tokensJson);
        string memory json = vm.serializeString(root, "vaults", vaultsJson);
        vm.createDir("../../deployments/local", true);
        vm.writeJson(json, OUTPUT);
    }

    function _name(bytes32 symbol) internal pure returns (string memory) {
        uint256 length;
        while (length < 32 && symbol[length] != 0) ++length;
        bytes memory out = new bytes(length);
        for (uint256 i; i < length; ++i) {
            out[i] = symbol[i];
        }
        return string(out);
    }
}
