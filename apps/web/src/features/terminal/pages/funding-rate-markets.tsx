"use client";

import type { WorkspaceFeed, WorkspaceFundingMarket } from "@naryx/sdk";
import Link from "next/link";
import { useState } from "react";
import { useMarketWorkspace } from "./use-market-workspace";
import styles from "./market-workspace.module.css";

const percent = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 3 });
const apr = (rate: string | null) => rate === null ? "Unavailable" : percent.format(Number(rate));
const date = (value: number | null) => value === null ? "Unpublished" : new Date(value).toLocaleString();

export function FundingRateMarkets({ baseUrl }: { baseUrl: string | null }) {
  const source = useMarketWorkspace<WorkspaceFeed<WorkspaceFundingMarket> & { complete: boolean }>(baseUrl, "/v1/workspace/funding-markets", 45_000);
  const [query, setQuery] = useState("");
  const [selected, select] = useState<number | null>(null);
  const [kind, setKind] = useState("all");
  const term = query.trim().toLowerCase();
  const markets = (source.data?.entries ?? []).filter((row) => (kind === "all" || row.spread === (kind === "spread"))
    && [row.name, row.symbol, row.underlying, row.fundingSource].some((item) => item?.toLowerCase().includes(term)));
  const market = markets.find((row) => row.id === selected) ?? markets[0];
  const symbol = market?.underlying?.toUpperCase() ?? "";
  return <section className={styles.panel} aria-labelledby="funding-rates-title">
    <div className={styles.panelHead}><h2 id="funding-rates-title">Funding rates and spreads</h2><span>Boros / Arbitrum reference data</span></div>
    <div className={styles.catalogueTools}>
      <label className={styles.field}>Source or asset <input value={query} maxLength={80} onChange={(event) => setQuery(event.target.value)} placeholder="BTC, ETH, Hyperliquid" /></label>
      <label className={styles.field}>Type <select value={kind} onChange={(event) => setKind(event.target.value)}>
        <option value="all">All types</option><option value="funding">Funding rate</option><option value="spread">Funding spread</option>
      </select></label>
      {market ? <label className={styles.field}>Market <select value={market.id} onChange={(event) => select(Number(event.target.value))}>
        {markets.map((row) => <option key={row.id} value={row.id}>{row.name} / {new Date(row.maturityAtMs).toLocaleDateString()}</option>)}
      </select></label> : null}
    </div>
    {source.loading ? <p className={styles.notice}>Reading funding-rate markets</p> : null}
    {source.error ? <p className={styles.notice}>The Boros catalogue is unavailable or stale.</p> : null}
    {source.data?.complete === false ? <p className={styles.caption}>Showing the first pages of the Boros catalogue.</p> : null}
    {source.data && !market ? <p className={styles.notice}>No matching dated markets.</p> : null}
    {market && source.data ? <>
      <dl className={styles.stats}><div><dt>Reference</dt><dd>{market.fundingSource ?? market.name}</dd></div>
        <div><dt>Maturity</dt><dd>{date(market.maturityAtMs)}</dd></div>
        <div><dt>Mark APR</dt><dd>{apr(market.markApr)}</dd></div><div><dt>Mid APR</dt><dd>{apr(market.midApr)}</dd></div>
        <div><dt>Floating APR</dt><dd>{apr(market.floatingApr)}</dd></div><div><dt>Next settlement</dt><dd>{date(market.nextSettlementAtMs)}</dd></div></dl>
      <p className={styles.caption}>{market.settlementSeconds ? `Settlement interval ${market.settlementSeconds / 3_600} hours. ` : ""}Values fetched {date(source.data.observedAtMs)}. Rates shown for discovery.</p>
      <div className={`${styles.actionRow} ${styles.predictControls}`}>
        <a href={`https://arbiscan.io/address/${market.address}`} target="_blank" rel="noreferrer">View market contract</a>
        {/^[A-Z0-9.-]{1,16}$/.test(symbol) ? <Link href={`/events?symbol=${encodeURIComponent(symbol)}`}>Related events</Link> : null}
      </div>
    </> : null}
  </section>;
}
