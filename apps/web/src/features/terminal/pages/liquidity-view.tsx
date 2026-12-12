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
import { WorkspaceSections } from "./workspace-sections";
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
  const levels = snapshot.shards.flatMap((shard) => shard.quoteLevels.map((level) => ({ shard, level })));
  const fresh = levels.filter(({ level }) => level.validUntilValue > now);
  const funded = fresh.filter(({ shard }) => shard.availableCapacity > BigInt(0));
  const expired = levels.filter(({ level }) => level.validUntilValue <= now);
  return <section className={styles.card} aria-labelledby="maker-readiness-title">
    <div className={styles.cardHead}><div>
      <h2 id="maker-readiness-title">Quote readiness</h2>
      <p>Check which quotes are current and backed by available capital.</p>
    </div><span className={expired.length === 0 && funded.length > 0 ? styles.pillOk : styles.pillWarn}>
      {expired.length === 0 && funded.length > 0 ? "Ready" : "Review required"}</span></div>
    <div className={styles.summary} aria-label="Maker readiness summary">
      <div><span>Fresh levels</span><strong>{fresh.length}/{levels.length}</strong><small>valid after as-of time</small></div>
      <div><span>Funded levels</span><strong>{funded.length}</strong><small>from capacity with remaining atoms</small></div>
      <div><span>Expired levels</span><strong>{expired.length}</strong><small>not executable</small></div>
      <div><span>Funded scopes</span><strong>{activeCap.length}</strong><small>with capital remaining</small></div>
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

  const unavailable = <div className={styles.empty} role="status">
    <strong>{unconfigured ? "No package maker configured" : loading ? "Loading maker data" : "Maker service unavailable"}</strong>
    {unconfigured ? <p>Connect a Naryx solver to see package quotes and capacity here.</p>
      : !loading ? <p>Refresh to try reading the solver again.</p> : null}
  </div>;

  const quotes = <>
    {snapshot ? <>
      <MakerQuoteReadiness snapshot={snapshot} />
      <section className={styles.card} aria-labelledby="quote-shards-title">
        <div className={styles.cardHead}>
          <h2 id="quote-shards-title">Quotes by market</h2>
          <p>Status and usage for each EVM package market.</p>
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
              {snapshot.shards.length === 0 ? <tr><td colSpan={7}><div className={styles.empty}><strong>No EVM maker-control shards</strong><p>This store has not published a shard. Open the onchain book below to check Solana quotes.</p></div></td></tr> : null}
            </tbody>
          </table>
        </div>
      </section>

      <section className={styles.card} aria-labelledby="quote-ladders-title">
        <div className={styles.cardHead}>
          <h2 id="quote-ladders-title">Bid and ask levels</h2>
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

    </> : unavailable}
    <details className={styles.disclosure}>
      <summary>Solana onchain book</summary>
      <OnchainStandingBook baseUrl={privateApiBaseUrl} />
    </details>
  </>;

  const capacity = snapshot ? (
    <section className={styles.card} aria-labelledby="capacity-title">
      <div className={styles.cardHead}>
        <h2 id="capacity-title">Available capital</h2>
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

  ) : unavailable;

  return <main className={styles.page}>
    <div className={styles.pageHead}>
      <div><h1>Maker tools</h1><p>Monitor package quotes and capital for your Naryx solver.</p></div>
      <div className={styles.headActions}>
        <Link className={styles.ghost} href="/events?view=trading&predictView=liquidity#predict-devnet">Prediction liquidity</Link>
        {privateProvider !== null ? <button type="button" className={styles.ghost} onClick={refresh} disabled={loading}>
          {loading ? "Refreshing" : "Refresh"}
        </button> : null}
      </div>
    </div>
    {snapshot && (load.status === "error" || load.status === "unconfigured") ? (
      <p className={styles.notice} role="status">Refresh failed. The displayed snapshot may be stale.</p>
    ) : null}
    <WorkspaceSections label="Maker views" sections={[
      { id: "quotes", title: "Package quotes", content: quotes },
      { id: "capacity", title: "Capital", content: capacity },
      { id: "controls", title: "Operator controls", content: privateProvider && snapshot
        ? <MakerControlPanel provider={privateProvider} snapshot={snapshot} refresh={refresh} /> : unavailable },
    ]} />
  </main>;
}
