"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { parseUnits } from "viem";
import { AssetIcon, ChainIcon } from "@/features/brand/chain-icons";
import { useEvmWallet } from "@/features/wallet/evm-wallet";
import { useSolanaWallet } from "@/features/wallet/solana-wallet";
import { shortAddress, useWalletModal } from "@/features/wallet/wallet-modal";
import type { DomainId } from "../terminal-view-model";
import { DOMAIN_META, DOMAIN_ORDER, EXIT_UNAVAILABLE, domainLive, useTerminal } from "../shell/terminal-context";
import { attemptsOf } from "../shell/attempt-index";
import { useEvmBalances, useHyperliquidBalance, useSolanaBalance, type Amount, type ChainBalance } from "./use-balances";
import { formatAtomicAmount, formatScaledInteger } from "../format";
import { TransactionLink } from "../transaction-status";
import { usePortfolioIntelligence, type ObservationStatus } from "./use-portfolio-intelligence";
import { NativeClearingCard, RiskDomainsCard, useNativeClearing } from "./clearing-and-risk";
import { NativeCashMarkets } from "./native-cash-markets";
import { HyperliquidTestPool } from "./hyperliquid-test-pool";
import { StrategyPositionsTable, useStrategyPositions } from "./strategy-positions";
import { PortfolioScenarioLab } from "./portfolio-scenario-lab";
import { PortfolioEvents } from "./portfolio-event-context";
import { PredictPositions } from "./predict-devnet-trading";
import { AaveTestnetCredit } from "./aave-testnet-credit";
import { StrategyEntryManager, StrategyLifecycleManager } from "./strategy-lifecycle-manager";
import { StrategyNovation } from "./strategy-novation";
import { usePositions } from "./use-positions";
import { GAS_FAUCETS, TEST_USDC_GRANT, useTestUsdcFaucets } from "./use-test-usdc";
import { WorkspaceSections } from "./workspace-sections";
import styles from "./pages.module.css";

const POSITION_COLUMNS = ["Package", "Chain", "Size", "Entry notional", "State", ""];
const INTELLIGENCE_COLUMNS = ["Strategy account", "Position evidence", "Marked exposure", "Close cost", "10% stress loss", "Available collateral", "Risk domains", "Freshness"];

/** What each chain's account is and the limits the code enforces on it. Nothing here claims a deployment. */
const ACCOUNT_TERMS: Readonly<Record<DomainId, readonly (readonly [string, string])[]>> = {
  solana: [
    ["Signer", "Your Wallet Standard account signs every package"],
    ["Settlement", "Atomic: every leg settles in one transaction, or none does"],
    ["Review", "The exact transaction is shown before any Devnet signature"],
    ["Spot venue", "Firm solver inventory reservation on Solana Devnet"],
    ["Perp venue", "Naryx test perpetual market on Solana Devnet, priced from Pyth"],
    ["Quote asset", "Naryx test USDC (free claim on this page)"],
  ],
  base: [
    ["Strategy account", "NaryxStrategyAccount, one per owner"],
    ["Authority", "Owner signs every package; a delegate may only submit an owner-signed recovery exit"],
    ["Ownership transfer", "Two-step: the new owner must accept"],
    ["Spot venue", "Uniswap V3 on Base Sepolia (WETH / test USDC pool)"],
    ["Perp venue", "Naryx test perpetual market on Base Sepolia, priced from Chainlink; not a third-party exchange"],
    ["Quote asset", "Naryx Test USDC (free claim on this page)"],
  ],
  arbitrum: [
    ["Strategy account", "GMX V2 isolated account, one per owner"],
    ["Settlement", "The solver settles within its window or its bond pays the signed fault amount"],
    ["Ownership transfer", "Two-step: the new owner must accept"],
    ["Spot venue", "Uniswap V3 on Arbitrum Sepolia (WETH / USDC.SG pool)"],
    ["Perp venue", "GMX V2 on Arbitrum Sepolia"],
    ["Quote asset", "GMX test USDC (USDC.SG), the GMX market's collateral; free claim on this page"],
  ],
  hyperliquid: [
    ["Account mode", "Standard only; unified, default, and portfolio-margin accounts are refused"],
    ["Ledgers", "Spot and perpetual USDC are funded separately"],
    ["Executor", "Enrolled trade-only API wallet; review the active execution account before authorizing trades"],
    ["Recovery", "Bounded by the signed price, deadline, loss, fee, and residual policy"],
    ["Venue", "Hyperliquid testnet spot and perpetuals (HyperCore)"],
    ["Quote asset", "Hyperliquid testnet USDC in the active trading account, with separate spot and perpetual ledgers"],
  ],
};

function amountText(amount: Amount, balance: ChainBalance, connected: boolean, quote = false) {
  if (!connected) return <span className={styles.dim}>-</span>;
  if (quote && balance.quoteUnconfigured) return <span className={styles.dim} title="This deployment has not set its quote token">Not configured</span>;
  if (balance.loading) return <span className={styles.dim}>Loading</span>;
  if (!amount) return <span className={styles.dim}>{balance.failed ? "Unavailable" : "-"}</span>;
  return <>{amount.value} <span className={styles.dim}>{amount.symbol}</span></>;
}

/** Sums each lane's full-precision balance as integer atoms; the total is truncated toward zero to cents. */
function sumUsdc(amounts: readonly Amount[]): string | null {
  const exact = amounts.flatMap((amount) => amount?.exact === undefined ? [] : [amount.exact]);
  if (exact.length === 0) return null;
  const scale = Math.max(2, ...exact.map((value) => value.split(".")[1]?.length ?? 0));
  const total = exact.reduce((sum, value) => sum + parseUnits(value, scale), BigInt(0));
  const cents = total / BigInt(10) ** BigInt(scale - 2);
  const absolute = cents < BigInt(0) ? -cents : cents;
  return `${cents < BigInt(0) ? "-" : ""}${(absolute / BigInt(100)).toLocaleString("en-US")}.${(absolute % BigInt(100)).toString().padStart(2, "0")}`;
}

function shortId(value: string): string {
  return value.length > 22 ? `${value.slice(0, 12)}...${value.slice(-6)}` : value;
}

function ageText(value: bigint): string {
  if (value < BigInt(1_000)) return "Now";
  if (value < BigInt(60_000)) return `${value / BigInt(1_000)} s`;
  if (value < BigInt(3_600_000)) return `${value / BigInt(60_000)} min`;
  if (value < BigInt(86_400_000)) return `${value / BigInt(3_600_000)} h`;
  return `${value / BigInt(86_400_000)} d`;
}

function missing(status: ObservationStatus) {
  return status === "unavailable"
    ? <span className={styles.dim} title="The read failed or this store is not configured on the server">Unavailable</span>
    : <span className={styles.dim}>No observation</span>;
}

function StrategyManagement({
  baseUrl,
  connected,
  strategies,
  refresh,
}: {
  baseUrl: string | null;
  connected: boolean;
  strategies: Parameters<typeof StrategyLifecycleManager>[0]["strategies"];
  refresh(): Promise<void>;
}) {
  const searchParams = useSearchParams();
  const receipt = searchParams.get("receipt") ?? "";
  const state = searchParams.get("state") ?? "";
  const validReceipt = /^[0-9a-f]{64}$/.test(receipt) ? receipt : "";
  const validState = /^[0-9a-f]{64}$/.test(state) ? state : "";

  if (baseUrl === null) return null;
  return (
    <>
      {connected ? (
        <StrategyEntryManager
          key={`entry-${validReceipt}`}
          baseUrl={baseUrl}
          refresh={refresh}
          initialReceiptHash={validState === "" ? validReceipt : ""}
        />
      ) : null}
      {strategies.length > 0 ? (
        <StrategyLifecycleManager
          key={`lifecycle-${validReceipt}-${validState}`}
          baseUrl={baseUrl}
          strategies={strategies}
          refresh={refresh}
          initialReceiptHash={validState === "" ? "" : validReceipt}
          initialStateHash={validState}
        />
      ) : null}
      {connected ? <StrategyNovation baseUrl={baseUrl} strategies={strategies} refresh={refresh} /> : null}
    </>
  );
}

export function PortfolioView() {
  const { selectedDomain, setSelectedDomain, runtimeHealth, healthState, attempts, publicApiBaseUrl } = useTerminal();
  const router = useRouter();
  const { positions, loading: positionsLoading, unreadable } = usePositions();
  const solana = useSolanaWallet();
  const evm = useEvmWallet();
  const modal = useWalletModal();
  const solanaAddress = solana.selectedAccount?.address ?? null;
  const evmAddress = evm.account;
  const intelligence = usePortfolioIntelligence(publicApiBaseUrl, [solanaAddress, evmAddress]);
  const strategyPositions = useStrategyPositions();
  const clearing = useNativeClearing(publicApiBaseUrl, [solanaAddress, evmAddress?.toLowerCase() ?? null].filter((owner): owner is string => owner !== null));
  const riskDomainIds = [...new Set([
    ...intelligence.rows.flatMap((row) => row.riskDomainIds),
    ...clearing.accounts.map((entry) => entry.domain.policy.riskDomainId),
  ])].sort();
  const evmBalances = useEvmBalances(evmAddress);
  const balances: Readonly<Record<DomainId, ChainBalance>> = {
    solana: useSolanaBalance(solanaAddress),
    base: evmBalances.base,
    arbitrum: evmBalances.arbitrum,
    hyperliquid: useHyperliquidBalance(evmAddress),
  };
  const accountFor = (domain: DomainId) => (DOMAIN_META[domain].wallet === "solana" ? solanaAddress : evmAddress);
  // HyperCore spot and perpetual ledgers stay separate from the wallet-token total.
  const usdcTotal = sumUsdc([
    balances.solana.usdc,
    balances.base.usdc,
    balances.arbitrum.usdc,
  ]);
  const usdcPartial = DOMAIN_ORDER.some((domain) => {
    const balance = balances[domain];
    return domain !== "hyperliquid" && accountFor(domain) !== null && (balance.loading || balance.failed
      || (!balance.quoteUnconfigured && balance.usdc === null));
  });
  const connectedCount = (solanaAddress ? 1 : 0) + (evmAddress ? 1 : 0);
  const faucets = useTestUsdcFaucets();
  const faucetNotices = DOMAIN_ORDER.flatMap((domain) => {
    const faucet = faucets[domain];
    const text = faucet.busy ?? faucet.error ?? faucet.message;
    return text ? [{ domain, text, error: faucet.error !== null && faucet.busy === null, hash: faucet.hash }] : [];
  });

  const balancesPanel = (
      <section className={styles.card} aria-labelledby="balances-title">
        <div className={styles.cardHead}>
          <h2 id="balances-title">Balances</h2>
        </div>
        <div className={styles.scroll}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th scope="col">Chain</th>
                <th scope="col">Account</th>
                <th scope="col" className={styles.num}>Gas</th>
                <th scope="col" className={styles.num}>USDC</th>
                <th scope="col">Execution</th>
                <th scope="col"><span className="sr-only">Action</span></th>
              </tr>
            </thead>
            <tbody>
              {DOMAIN_ORDER.map((domain) => {
                const meta = DOMAIN_META[domain];
                const account = accountFor(domain);
                const balance = balances[domain];
                const live = domainLive(domain, runtimeHealth);
                const faucet = faucets[domain];
                const gasFaucet = GAS_FAUCETS[domain];
                return (
                  <tr key={domain}>
                    <td>
                      <span className={styles.chainCell}>
                        <ChainIcon chain={domain} size={24} />
                        <span>
                          <strong>{meta.label}</strong>
                          <small>{meta.network}</small>
                        </span>
                      </span>
                    </td>
                    <td className={styles.mono} title={account ?? undefined}>
                      {account ? shortAddress(account, 6, 4) : <span className={styles.dim}>Not connected</span>}
                    </td>
                    <td className={styles.num}>
                      {domain === "hyperliquid"
                        ? <span className={styles.dim} title="HyperCore orders pay no gas">None</span>
                        : amountText(balance.gas, balance, account !== null)}
                    </td>
                    <td className={styles.num}>
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                        {account && balance.usdc ? <AssetIcon symbol="USDC" size={14} /> : null}
                        {domain === "hyperliquid" && account && balance.perpEquity
                          ? <span title="Spot balance / perpetual account equity">{balance.usdc?.value ?? "0"} <span className={styles.dim}>spot</span> / {balance.perpEquity.value} <span className={styles.dim}>perp</span></span>
                          : amountText(balance.usdc, balance, account !== null, true)}
                      </span>
                      {domain === "hyperliquid" && account ? <small className={styles.cellDetail}>Separate spot and perpetual ledgers</small> : null}
                    </td>
                    <td>
                      <span className={live ? styles.pillOk : styles.pill}>
                        {healthState === "unconfigured" ? "Preview" : live ? "Live" : healthState === "checking" ? "Checking" : "Preview"}
                      </span>
                    </td>
                    <td className={styles.num}>
                      {account ? (
                        <span className={styles.rowActions}>
                          {gasFaucet ? (
                            <a className={styles.ghost} href={gasFaucet.href} target="_blank" rel="noopener noreferrer" title={`Get ${gasFaucet.label} for gas`}>Gas</a>
                          ) : null}
                          {faucet.available ? (
                            <button
                              type="button"
                              className={styles.ghost}
                              disabled={faucet.busy !== null}
                              aria-busy={faucet.busy !== null}
                              onClick={() => void faucet.claim()}
                            >
                              {faucet.busy !== null ? "Claiming" : faucet.needsSwitch ? `Switch to ${meta.network}` : "Get test USDC"}
                            </button>
                          ) : null}
                          <Link className={styles.ghost} href="/trade" onClick={() => setSelectedDomain(domain)}>Trade</Link>
                        </span>
                      ) : (
                        <button type="button" className={styles.ghost} onClick={() => modal.open(meta.wallet)}>Connect</button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {faucetNotices.length > 0 ? (
          <div className={styles.cardBody} role="status" aria-live="polite">
            {faucetNotices.map((notice) => (
              <p key={notice.domain} className={notice.error ? styles.noticeError : styles.noticeOk}>
                {DOMAIN_META[notice.domain].label}: {notice.text}
                {notice.hash ? <> <TransactionLink domain={notice.domain} hash={notice.hash}>View transaction</TransactionLink></> : null}
              </p>
            ))}
          </div>
        ) : null}
        <details className={styles.fundingDetails}>
          <summary>Testnet funding details</summary>
          <p>Each test USDC claim adds {TEST_USDC_GRANT}. Use the chain faucet for gas. Hyperliquid spot and perpetual balances sit outside the USDC total. Fund the trading account shown during enrollment before trading there.</p>
        </details>
      </section>
  );
  const positionsPanel = (
      <section className={styles.card} aria-labelledby="positions-title">
        <div className={styles.cardHead}>
          <h2 id="positions-title">Positions</h2>
          <p>Open packages for your connected wallets.</p>
        </div>
        {unreadable.length > 0 ? (
          <p className={styles.noticeError} role="status">
            Could not read open packages on {unreadable.map((domain) => DOMAIN_META[domain].label).join(", ")}. Retrying.
          </p>
        ) : null}
        {DOMAIN_ORDER.filter((domain) => EXIT_UNAVAILABLE[domain] !== undefined
          && positions.some((position) => position.domain === domain && position.state === "Open")).map((domain) => (
          <p key={domain} className={styles.notice} role="status">{EXIT_UNAVAILABLE[domain]}</p>
        ))}
        <div className={styles.scroll}>
          <table className={styles.table}>
            <thead>
              <tr>
                {POSITION_COLUMNS.map((column, index) => (
                  <th key={column || "action"} scope="col" className={index >= 2 && index <= 3 ? styles.num : undefined}>
                    {column || <span className="sr-only">Action</span>}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {positions.length === 0 ? (
                <tr>
                  <td colSpan={POSITION_COLUMNS.length}>
                    <div className={styles.empty}>
                      <strong>{positionsLoading ? "Reading open packages" : "No open packages"}</strong>
                      <p>A package appears here once it is entered, with its size, entry notional, and state. Connect the wallet that owns it.</p>
                      <Link href="/trade">Open a package</Link>
                    </div>
                  </td>
                </tr>
              ) : positions.map((position) => (
                <tr key={position.key}>
                  <td className={styles.mono}>{position.packageId}</td>
                  <td>
                    <span className={styles.chainCell}>
                      <ChainIcon chain={position.domain} size={20} />
                      <span>
                        <strong>{DOMAIN_META[position.domain].label}</strong>
                        <small>{DOMAIN_META[position.domain].network}</small>
                      </span>
                    </span>
                  </td>
                  <td className={styles.num}>{position.size}</td>
                  <td className={styles.num}>{position.entryNotional ?? <span className={styles.dim}>-</span>}</td>
                  <td>
                    <span className={position.state === "Open" ? styles.pillOk : position.state === "Unresolved" ? styles.pillBad : styles.pillWarn}>
                      {position.state}
                    </span>
                  </td>
                  <td className={styles.num}>
                    {position.state === "Open" && EXIT_UNAVAILABLE[position.domain] !== undefined ? (
                      <span className={styles.dim} title={EXIT_UNAVAILABLE[position.domain]}>Exit not available yet</span>
                    ) : position.state === "Open" ? (
                      <button
                        type="button"
                        className={styles.ghost}
                        aria-label={`Exit the ${DOMAIN_META[position.domain].network} package ${position.packageId}`}
                        onClick={() => {
                          const params = new URLSearchParams({ mode: "exit", lane: position.domain });
                          if (position.exitId !== null) params.set("package", position.exitId);
                          setSelectedDomain(position.domain);
                          router.push(`/trade?${params.toString()}`);
                        }}
                      >
                        Exit
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <StrategyPositionsTable state={strategyPositions} />
      </section>
  );
  const clearingPanel = (
      <section className={styles.card} aria-labelledby="portfolio-intelligence-title">
        <div className={styles.cardHead}>
          <h2 id="portfolio-intelligence-title">Clearing intelligence</h2>
          <p>Signed position and collateral observations used for package comparison. An observation proves its configured publisher, not the venue itself.</p>
        </div>
        {intelligence.unreadableOwners > 0 || intelligence.unreadableStrategies > 0 ? (
          <p className={styles.noticeError} role="status">
            {intelligence.unreadableOwners > 0 ? `${intelligence.unreadableOwners} wallet's strategy list could not be read. ` : ""}
            {intelligence.unreadableStrategies > 0 ? `${intelligence.unreadableStrategies} strateg${intelligence.unreadableStrategies === 1 ? "y" : "ies"} could not be read and ${intelligence.unreadableStrategies === 1 ? "is" : "are"} missing below. ` : ""}
            Retrying.
          </p>
        ) : null}
        <div className={styles.scroll}>
          <table className={styles.table}>
            <thead>
              <tr>
                {INTELLIGENCE_COLUMNS.map((column, index) => (
                  <th key={column} scope="col" className={index >= 2 && index <= 5 ? styles.num : undefined}>{column}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {intelligence.rows.length === 0 ? (
                <tr>
                  <td colSpan={INTELLIGENCE_COLUMNS.length}>
                    <div className={styles.empty}>
                      <strong>{intelligence.loading ? "Reading signed portfolio state" : intelligence.unavailable ? "Signed portfolio state unavailable" : !intelligence.configured ? "Public portfolio API not configured" : connectedCount === 0 ? "Connect a wallet" : "No signed strategy state yet"}</strong>
                      <p>{intelligence.unavailable
                        ? "The last request failed, so no position or collateral amount is inferred."
                        : "Open strategy accounts appear here after configured observation authorities publish their current state."}</p>
                    </div>
                  </td>
                </tr>
              ) : intelligence.rows.map((row) => {
                const ages = [row.positionAgeMs, ...row.collateral.map((source) => source.ageMs)].filter((age): age is bigint => age !== null);
                const oldest = ages.reduce<bigint | null>((current, age) => current === null || age > current ? age : current, null);
                const stale = oldest !== null && oldest > BigInt(300_000);
                const riskDomains = row.riskDomainIds;
                return (
                  <tr key={row.strategyId}>
                    <td className={styles.mono} title={row.strategyId}>{shortId(row.strategyId)}</td>
                    <td>
                      {row.riskStatus === "observed" ? (
                        <>
                          <strong>{row.positionCount}</strong> <span className={styles.dim}>positions</span>
                          <small className={styles.cellDetail}>{row.positionSources} signed source{row.positionSources === 1 ? "" : "s"}</small>
                        </>
                      ) : missing(row.riskStatus)}
                    </td>
                    <td className={styles.num}>
                      {row.risk.length === 0 ? missing(row.riskStatus) : (
                        <span className={styles.cellStack}>
                          {row.risk.map((group) => (
                            <span key={`${group.assetId}:${group.decimals}`} title="Net marked exposure and gross absolute marked exposure from locally verified position snapshots">
                              {formatAtomicAmount(group.netNotionalAtoms, group.decimals, group.assetId.toUpperCase())} <span className={styles.dim}>net</span>
                              <small className={styles.cellDetail}>{formatAtomicAmount(group.grossNotionalAtoms, group.decimals, group.assetId.toUpperCase())} gross</small>
                            </span>
                          ))}
                        </span>
                      )}
                    </td>
                    <td className={styles.num}>
                      {row.risk.length === 0 ? missing(row.riskStatus) : (
                        <span className={styles.cellStack}>
                          {row.risk.map((group) => (
                            <span key={`${group.assetId}:${group.decimals}`} title="Locally replayed uniform price shocks with close costs stressed to 150%">
                              {formatAtomicAmount(group.downShockLossAtoms, group.decimals, group.assetId.toUpperCase())} <span className={styles.dim}>down</span>
                              <small className={styles.cellDetail}>{formatAtomicAmount(group.upShockLossAtoms, group.decimals, group.assetId.toUpperCase())} up</small>
                            </span>
                          ))}
                        </span>
                      )}
                    </td>
                    <td className={styles.num}>
                      {row.risk.length === 0 ? missing(row.riskStatus) : (
                        <span className={styles.cellStack}>
                          {row.risk.map((group) => (
                            <span key={`${group.assetId}:${group.decimals}`} title="Executable cost of the configured close routes, recomputed locally from signed position evidence">
                              {formatAtomicAmount(group.closeCostAtoms, group.decimals, group.assetId.toUpperCase())}
                              <small className={styles.cellDetail}>{group.fullyClosable ? `Closable in ${ageText(group.timeToUnwindMs)}` : "Incomplete close liquidity"}</small>
                            </span>
                          ))}
                        </span>
                      )}
                    </td>
                    <td className={styles.num}>
                      {row.collateral.length === 0 ? missing(row.collateralStatus) : (
                        <span className={styles.cellStack}>
                          {row.collateral.map((source) => (
                            <span key={`${source.sourceId}:${source.assetId}:${source.riskDomainId}`} title={`${source.sourceId}; ${source.mode}; ${formatScaledInteger(source.haircutBps, 2, "%")} haircut`}>
                              {formatAtomicAmount(source.availableAtoms, source.decimals, source.assetId.toUpperCase())}
                            </span>
                          ))}
                        </span>
                      )}
                    </td>
                    <td>
                      {riskDomains.length === 0 ? <span className={styles.dim}>-</span> : (
                        <span className={styles.cellStack}>{riskDomains.map((domain) => <span key={domain}>{domain}</span>)}</span>
                      )}
                    </td>
                    <td>
                      <span className={oldest === null ? styles.pill : stale ? styles.pillWarn : styles.pillOk}>
                        {oldest === null ? "Missing" : stale ? `Stale ${ageText(oldest)}` : `Observed ${ageText(oldest)}`}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
  );
  const termsPanel = (
      <section className={styles.card} aria-labelledby="account-terms-title">
        <div className={styles.cardHead}>
          <ChainIcon chain={selectedDomain} size={16} />
          <h2 id="account-terms-title">{DOMAIN_META[selectedDomain].label} account terms</h2>
          <div className={styles.headActions} role="group" aria-label="Chain">
            {DOMAIN_ORDER.map((domain) => (
              <button
                key={domain}
                type="button"
                className={styles.ghost}
                aria-pressed={domain === selectedDomain}
                style={domain === selectedDomain ? { borderColor: "var(--line-strong)", color: "var(--text-primary)" } : undefined}
                onClick={() => setSelectedDomain(domain)}
              >
                {DOMAIN_META[domain].label}
              </button>
            ))}
          </div>
        </div>
        <dl className={`${styles.facts} ${styles.cardBody}`}>
          {ACCOUNT_TERMS[selectedDomain].map(([term, detail]) => (
            <div key={term} style={{ display: "contents" }}>
              <dt>{term}</dt>
              <dd style={{ whiteSpace: "normal", textAlign: "left" }}>{detail}</dd>
            </div>
          ))}
        </dl>
      </section>
  );

  return (
    <main className={styles.page}>
      <div className={styles.pageHead}>
        <div>
          <h1>Portfolio</h1>
          <p>Balances and open positions across your testnet accounts.</p>
        </div>
        <nav className={styles.headActions} aria-label="Portfolio shortcuts">
          <Link className={styles.ghost} href="/activity">Activity</Link>
          <Link className={styles.ghost} href="/markets?view=perps#naryx-test-perp">SOL perpetual</Link>
          <Link className={styles.ghost} href="#prediction-holdings">Predictions</Link>
          <Link className={styles.ghost} href="#testnet-credit">Credit</Link>
        </nav>
      </div>

      <div className={styles.summary}>
        <div>
          <span>Testnet USDC</span>
          <strong>{usdcTotal !== null ? `$${usdcTotal}` : "-"}</strong>
          <small>{usdcPartial ? "Partial: some balances not read" : "Solana, Base, and Arbitrum accounts"}</small>
        </div>
        <div>
          <span>Open packages</span>
          <strong>{(positionsLoading || strategyPositions.loading) && positions.length + strategyPositions.positions.length === 0 ? "-" : positions.length + strategyPositions.positions.length}</strong>
          <small>{unreadable.length > 0 || strategyPositions.unreadable.length > 0 ? "Some sources could not be read" : "Read from each network and the strategy store"}</small>
        </div>
        <div>
          <span>Local package attempts</span>
          <strong>{attemptsOf(attempts, [solanaAddress, evmAddress].filter((owner): owner is string => owner !== null)).length}</strong>
          <small>For connected wallets</small>
        </div>
        <div>
          <span>Accounts connected</span>
          <strong>{connectedCount} of 2</strong>
          <small>Solana and one EVM account</small>
        </div>
      </div>

      <div className={styles.portfolioOverview}>
        {balancesPanel}
        {positionsPanel}
      </div>

      <Suspense fallback={null}>
        <StrategyManagement
          baseUrl={publicApiBaseUrl}
          connected={connectedCount > 0}
          strategies={intelligence.rows}
          refresh={intelligence.refresh}
        />
      </Suspense>

      <div className={styles.portfolioServices}>
        <PredictPositions baseUrl={publicApiBaseUrl} />
        <AaveTestnetCredit />
      </div>

      <WorkspaceSections label="Portfolio tools" sections={[
        { id: "risk", title: "Risk", content: <>
          {intelligence.rows.length === 0 && riskDomainIds.length === 0 ? (
            <section className={styles.card} aria-label="Portfolio risk">
              <div className={styles.empty} role="status">
                <strong>{intelligence.loading ? "Loading risk data" : intelligence.unavailable ? "Risk data unavailable" : "No risk data yet"}</strong>
                {!intelligence.loading && !intelligence.unavailable ? <p>{connectedCount === 0
                  ? "Connect a wallet with strategies to see risk and exposure."
                  : "Risk and exposure appear when strategy observations are available."}</p> : null}
              </div>
            </section>
          ) : null}
          <PortfolioEvents rows={intelligence.rows} baseUrl={publicApiBaseUrl} />
          <PortfolioScenarioLab rows={intelligence.rows} baseUrl={publicApiBaseUrl} />
          <RiskDomainsCard baseUrl={publicApiBaseUrl} ids={riskDomainIds} clearingDomains={clearing.domains} />
        </> },
        { id: "clearing", title: "Clearing", content: <>
          {clearingPanel}
          <NativeClearingCard state={clearing} connected={connectedCount > 0} />
        </> },
        { id: "accounts", title: "Account tools", content: <>
          <NativeCashMarkets />
          <HyperliquidTestPool baseUrl={publicApiBaseUrl} />
          {termsPanel}
        </> },
      ]} />
    </main>
  );
}
