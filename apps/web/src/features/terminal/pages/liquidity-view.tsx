"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useTerminal } from "../shell/terminal-context";
import {
  MakerOperationsUnconfiguredError,
  type MakerOperationsSnapshot,
  type MakerShardView,
} from "../private-http-terminal-provider";
import { MakerControlPanel } from "./maker-control-panel";
import { OnchainStandingBook } from "./onchain-standing-book";
import styles from "./pages.module.css";

type LoadState = Readonly<{
  status: "idle" | "loading" | "ready" | "error" | "unconfigured";
  snapshot: MakerOperationsSnapshot | null;
}>;

function number(value: bigint): string {
  return value.toLocaleString("en-US");
}

function percent(value: bigint): string {
  const whole = value / BigInt(100);
  const fraction = value % BigInt(100);
  return `${whole}.${fraction.toString().padStart(2, "0")}%`;
}

function statusClass(state: MakerShardView["state"] | "ACTIVE" | "REDUCE_ONLY"): string {
  if (state === "LIVE" || state === "ACTIVE") return styles.pillOk;
  if (state === "EMPTY") return styles.pill;
  return state === "REDUCE_ONLY" || state === "HEARTBEAT_EXPIRED" || state === "CAPACITY_EXHAUSTED"
    ? styles.pillWarn
    : styles.pillBad;
}

function short(value: string): string {
  return value.length > 24 ? `${value.slice(0, 14)}...${value.slice(-6)}` : value;
}

function MakerQuoteReadiness({ snapshot }: { snapshot: MakerOperationsSnapshot }) {
  const now = snapshot.asOfValue;
  const activeCap = snapshot.capacities.filter((cap) => cap.state === "ACTIVE" && cap.remainingAtoms > BigInt(0));
  const totalRemaining = activeCap.reduce((sum, cap) => sum + cap.remainingAtoms, BigInt(0));
  const levels = snapshot.shards.flatMap((shard) => shard.quoteLevels.map((level) => ({ shard, level })));
  const fresh = levels.filter(({ level }) => level.validUntilValue > now);
  const funded = fresh.filter(({ shard }) => shard.availableCapacity > BigInt(0));
  const expired = levels.filter(({ level }) => level.validUntilValue <= now);
  return <section className={styles.card} aria-labelledby="maker-readiness-title">
    <div className={styles.cardHead}><div>
      <h2 id="maker-readiness-title">Quote readiness</h2>
      <p>Read-only check of whether displayed depth is fresh and backed by remaining capacity. Publishing or cancelling quotes is done by the solver process, not this console.</p>
    </div><span className={expired.length === 0 && funded.length > 0 ? styles.pillOk : styles.pillWarn}>
      {expired.length === 0 && funded.length > 0 ? "Ready" : "Review required"}</span></div>
    <div className={styles.summary} aria-label="Maker readiness summary">
      <div><span>Fresh levels</span><strong>{fresh.length}/{levels.length}</strong><small>valid after as-of time</small></div>
      <div><span>Funded levels</span><strong>{funded.length}</strong><small>from capacity with remaining atoms</small></div>
      <div><span>Expired levels</span><strong>{expired.length}</strong><small>not executable</small></div>
      <div><span>Remaining capacity</span><strong>{number(totalRemaining)}</strong><small>across active scopes</small></div>
    </div>
    {activeCap.length === 0 ? <p className={styles.notice}>No active capacity scope has remaining atoms, so displayed depth is not funded.</p> : null}
    {expired.length > 0 ? <p className={styles.notice}>{expired.length} quoted level(s) expired at or before the snapshot time and must be refreshed by the solver.</p> : null}
  </section>;
}

export function LiquidityView() {
  const { privateApiBaseUrl, privateProvider } = useTerminal();
  const [request, setRequest] = useState(0);
  const [load, setLoad] = useState<LoadState>({ status: "idle", snapshot: null });
  const refresh = useCallback(() => {
    setLoad((current) => ({ status: "loading", snapshot: current.snapshot }));
    setRequest((value) => value + 1);
  }, []);

  useEffect(() => {
    if (!privateProvider) return;
    const controller = new AbortController();
    privateProvider.getMakerOperations(controller.signal)
      .then((snapshot) => setLoad({ status: "ready", snapshot }))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        const status = error instanceof MakerOperationsUnconfiguredError ? "unconfigured" : "error";
        setLoad((current) => ({ status, snapshot: current.snapshot }));
      });
    return () => controller.abort();
  }, [privateProvider, request]);

  const snapshot = load.snapshot;
  const levels = snapshot?.shards.flatMap((shard) => shard.quoteLevels.map((level) => ({ shard, level }))) ?? [];
  const loading = load.status === "idle" || load.status === "loading";
  const unconfigured = privateProvider === null || load.status === "unconfigured";

  return (
    <main className={styles.page}>
      <div className={styles.pageHead}>
        <div>
          <h1>Maker tools</h1>
          <p>Manage solver liquidity or supply liquidity to a prediction market on Solana Devnet.</p>
        </div>
        <div className={styles.headActions}>
          <Link className={styles.ghost} href="/events?predictView=liquidity#predict-devnet">Prediction liquidity</Link>
          <button type="button" className={styles.ghost} onClick={refresh} disabled={loading || privateProvider === null}>
            {privateProvider === null ? "Unavailable" : loading ? "Refreshing" : "Refresh"}
          </button>
        </div>
      </div>

      {snapshot ? (
        <section className={styles.summary} aria-label="Maker summary">
          <div><span>EVM maker-control shards</span><strong>{snapshot.summary.liveShardCount}/{snapshot.summary.shardCount}</strong><small>{snapshot.solverId}</small></div>
          <div><span>Quoted levels</span><strong>{snapshot.summary.quotedLevelCount}</strong><small>Signed package bids and asks</small></div>
          <div><span>Active capacity scopes</span><strong>{snapshot.summary.activeCapacityScopeCount}/{snapshot.summary.capacityScopeCount}</strong><small>Fresh capital evidence</small></div>
          <div><span>Operational alerts</span><strong>{snapshot.summary.alertCount}</strong><small>Shard and capacity controls</small></div>
        </section>
      ) : null}

      <OnchainStandingBook baseUrl={privateApiBaseUrl} />

      {snapshot && (load.status === "error" || load.status === "unconfigured") ? (
        <p className={styles.notice} role="status">The latest refresh failed. Showing the snapshot as of {snapshot.asOfValue.toString()}, which may be stale.</p>
      ) : null}

      {!snapshot && unconfigured ? (
        <section className={styles.card}>
          <div className={styles.empty}>
            <strong>No maker configured</strong>
            <p>Maker tools are for liquidity providers running a Naryx solver. This deployment has none configured. Trading does not depend on this page.</p>
          </div>
        </section>
      ) : null}

      {!snapshot && load.status === "error" ? (
        <section className={styles.card}>
          <div className={styles.empty}>
            <strong>Maker operations are unavailable</strong>
            <p>The private service could not return maker operations. Refresh to try again.</p>
          </div>
        </section>
      ) : null}

      {snapshot ? (
        <>
          <MakerQuoteReadiness snapshot={snapshot} />
          <section className={styles.card} aria-labelledby="quote-shards-title">
            <div className={styles.cardHead}>
              <h2 id="quote-shards-title">EVM maker-control shards</h2>
              <p>One independently sequenced book per strategy market in this maker-control store.</p>
              <span className={styles.pill}>As of {snapshot.asOfValue.toString()}</span>
            </div>
            <div className={styles.scroll}>
              <table className={styles.table}>
                <thead><tr><th>Market</th><th>Domain</th><th>Status</th><th className={styles.num}>Levels</th><th className={styles.num}>Utilization</th><th className={styles.num}>Current fills</th><th className={styles.num}>Sequence</th></tr></thead>
                <tbody>
                  {snapshot.shards.map((shard) => (
                    <tr key={shard.shardHash}>
                      <td><span className={styles.cellStack}><strong>{shard.marketGroupId}</strong><small className={styles.cellDetail}>{shard.templateId}</small></span></td>
                      <td><span className={styles.cellStack}><span>{shard.domainId}</span><small className={styles.cellDetail}>{shard.environment}</small></span></td>
                      <td><span className={statusClass(shard.state)}>{shard.state.replaceAll("_", " ")}</span></td>
                      <td className={styles.num}>{shard.activeQuoteLevelCount}<small className={styles.cellDetail}>{shard.quoteLevels.length} signed</small></td>
                      <td className={styles.num} title={`${number(shard.reservedCapacity)} reserved of ${number(shard.inventoryCap)}`}>{percent(shard.utilizationBps)}</td>
                      <td className={styles.num}>{shard.fillCount}<small className={styles.cellDetail}>{number(shard.filledSize)} units</small></td>
                      <td className={styles.num}>{shard.shardSequence.toString()}<small className={styles.cellDetail}>ref {shard.referenceSequence.toString()}</small></td>
                    </tr>
                  ))}
                  {snapshot.shards.length === 0 ? <tr><td colSpan={7}><div className={styles.empty}><strong>No EVM maker-control shards</strong><p>This store has not published a shard. Solana&apos;s onchain quote shard is shown separately above.</p></div></td></tr> : null}
                </tbody>
              </table>
            </div>
          </section>

          <section className={styles.card} aria-labelledby="quote-ladders-title">
            <div className={styles.cardHead}>
              <h2 id="quote-ladders-title">Quote ladders</h2>
              <p>Parametric levels priced as signed offsets from each shard reference.</p>
            </div>
            <div className={styles.scroll}>
              <table className={styles.table}>
                <thead><tr><th>Market</th><th>Side</th><th className={styles.num}>Size</th><th className={styles.num}>Reference offset</th><th className={styles.num}>Maximum fee</th><th>Firmness</th><th>Reservation</th></tr></thead>
                <tbody>
                  {levels.map(({ shard, level }) => (
                    <tr key={`${shard.shardHash}:${level.levelId}`}>
                      <td>{shard.marketGroupId}<small className={styles.cellDetail}>level {level.levelId.toString()}</small></td>
                      <td><span className={level.direction === "BID" ? styles.pillOk : styles.pillWarn}>{level.direction}</span></td>
                      <td className={styles.num}>{number(level.size)}</td>
                      <td className={styles.num}>{level.referenceOffset > BigInt(0) ? "+" : ""}{number(level.referenceOffset)}</td>
                      <td className={styles.num}>{number(level.maximumFee)}</td>
                      <td>{level.quoteMode}<small className={styles.cellDetail}>{level.settlementClass}</small></td>
                      <td>{level.reservationPolicy}<small className={styles.cellDetail}>until {level.validUntilValue.toString()}</small></td>
                    </tr>
                  ))}
                  {levels.length === 0 ? <tr><td colSpan={7}><div className={styles.empty}><strong>No active levels</strong><p>Publish a signed quote shard to populate the ladder.</p></div></td></tr> : null}
                </tbody>
              </table>
            </div>
          </section>

          <section className={styles.card} aria-labelledby="capacity-title">
            <div className={styles.cardHead}>
              <h2 id="capacity-title">Capital and recovery capacity</h2>
              <p>Evidence-backed limits after outstanding firm commitments.</p>
            </div>
            <div className={styles.scroll}>
              <table className={styles.table}>
                <thead><tr><th>Scope</th><th>Asset</th><th>Status</th><th className={styles.num}>Available</th><th className={styles.num}>Committed</th><th className={styles.num}>Remaining</th><th>Evidence</th></tr></thead>
                <tbody>
                  {snapshot.capacities.map((capacity) => (
                    <tr key={capacity.scope}>
                      <td className={styles.mono} title={capacity.scope}>{short(capacity.scope)}<small className={styles.cellDetail}>{capacity.domainId}</small></td>
                      <td>{capacity.assetId}<small className={styles.cellDetail}>{capacity.decimals} decimals</small></td>
                      <td><span className={statusClass(capacity.state)}>{capacity.state.replaceAll("_", " ")}</span></td>
                      <td className={styles.num}>{number(capacity.availableAtoms)}</td>
                      <td className={styles.num}>{number(capacity.committedAtoms)}<small className={styles.cellDetail}>{number(capacity.committedRecoveryAtoms)} recovery</small></td>
                      <td className={styles.num}>{number(capacity.remainingAtoms)}</td>
                      <td>{capacity.evidenceGrade}<small className={styles.cellDetail}>until {capacity.expiresAtValue.toString()}</small></td>
                    </tr>
                  ))}
                  {snapshot.capacities.length === 0 ? <tr><td colSpan={7}><div className={styles.empty}><strong>No capacity evidence</strong><p>The solver cannot make evidence-backed firm commitments until it publishes a capacity record.</p></div></td></tr> : null}
                </tbody>
              </table>
            </div>
          </section>

          {privateProvider ? <MakerControlPanel provider={privateProvider} snapshot={snapshot} refresh={refresh} /> : null}

          <p className={styles.notice}>Quote and capacity signatures stay in the solver process. The terminal exposes only exact-state cancellation and one-way kill-switch activation through the authenticated operator relay.</p>
        </>
      ) : null}
    </main>
  );
}
