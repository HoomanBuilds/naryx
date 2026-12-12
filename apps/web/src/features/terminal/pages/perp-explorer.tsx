"use client";

import { InstrumentLogo } from "@/features/brand/instrument-logo";
import type { WorkspaceFeed, WorkspacePerp, WorkspacePerpContext, WorkspacePerpStats } from "@naryx/sdk";
import Link from "next/link";
import { useState } from "react";
import { EventOddsChart } from "./event-odds-chart";
import { LiquidationRiskPanel } from "./liquidation-risk-panel";
import { useMarketWorkspace } from "./use-market-workspace";
import styles from "./market-workspace.module.css";

const FIXED_LEVELS = 8;
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 6 });
const usd = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD", currencyDisplay: "narrowSymbol", notation: "compact", maximumFractionDigits: 2 });

function amount(value: string | null | undefined, format: (n: number) => string): string {
  const parsed = value === null || value === undefined ? NaN : Number(value);
  return Number.isFinite(parsed) ? format(parsed) : "-";
}

export function PhoenixBook({ book }: { book: WorkspacePerpContext["book"] }) {
  if (!book) return <p className={styles.notice}>Phoenix order book unavailable.</p>;
  return <div className={styles.books}>
    {(["bids", "asks"] as const).map((side) => <table key={side}>
      <caption>{side === "bids" ? "Bids" : "Asks"}</caption><thead><tr><th>Price</th><th>Size</th></tr></thead>
      <tbody>{book[side].length ? book[side].slice(0, FIXED_LEVELS).map(([price, size], index) => (
        <tr key={`${price}:${index}`}><td>{number.format(Number(price))}</td><td>{number.format(Number(size))}</td></tr>
      )) : <tr><td colSpan={2}>Empty</td></tr>}</tbody>
    </table>)}
  </div>;
}

export function PerpExplorer({ baseUrl, initialSymbol = null }: { baseUrl: string | null; initialSymbol?: string | null }) {
  const catalogue = useMarketWorkspace<WorkspaceFeed<WorkspacePerp>>(baseUrl, "/v1/workspace/perps", 90_000);
  const statsFeed = useMarketWorkspace<WorkspaceFeed<WorkspacePerpStats>>(baseUrl, "/v1/workspace/perps/stats", 20_000);
  const [query, setQuery] = useState("");
  const [assetClass, setAssetClass] = useState("all");
  const [selected, select] = useState<string | null>(initialSymbol);
  const entries = catalogue.data?.entries ?? [];
  const classes = [...new Set(entries.map((item) => item.assetClass ?? "unclassified"))].sort();
  const visible = entries.filter((item) => (assetClass === "all" || (item.assetClass ?? "unclassified") === assetClass)
    && `${item.symbol} ${item.name}`.toLowerCase().includes(query.trim().toLowerCase()));
  const market = visible.find((item) => item.symbol === selected) ?? visible[0];
  const details = useMarketWorkspace<WorkspacePerpContext>(baseUrl, market ? `/v1/workspace/perps/${encodeURIComponent(market.symbol)}` : null, 24_000);
  const stats = statsFeed.data?.entries.find((row) => row.symbol === market?.symbol) ?? null;
  const book = details.data?.book ?? null;
  const candles = details.data?.candles ?? null;

  return <section className={styles.panel} aria-labelledby="phoenix-market-title">
    <div className={styles.panelHead}><h2 id="phoenix-market-title">Perpetual markets</h2><span>Phoenix / Reference data</span></div>
    <div className={styles.catalogueTools}>
      <label className={styles.field}>Find a market <input value={query} maxLength={100} onChange={(e) => setQuery(e.target.value)} placeholder="Stock, crypto, gold" /></label>
      <label className={styles.field}>Asset class <select value={assetClass} onChange={(e) => setAssetClass(e.target.value)}>
        <option value="all">All classes</option>{classes.map((value) => <option key={value} value={value}>{value}</option>)}
      </select></label>
      {market ? <label className={styles.field}>Market <select value={market.symbol} onChange={(e) => select(e.target.value)}>
        {visible.map((item) => <option key={item.symbol} value={item.symbol}>{item.symbol} / {item.name}</option>)}
      </select></label> : null}
    </div>
    {catalogue.loading || details.loading ? <p className={styles.notice}>Reading Phoenix market data</p> : null}
    {catalogue.error || details.error ? <p className={styles.notice}>Phoenix market data is unavailable or stale.</p> : null}
    {market ? <div className={styles.marketContext}>
      <div className={styles.detailMain}>
        <dl className={styles.stats}><div><dt>Market</dt><dd className={styles.instrument}><InstrumentLogo key={market.symbol} symbol={market.symbol} url={market.iconUrl ?? null} size={18} /> {market.symbol}</dd></div>
          <div><dt>Venue status</dt><dd>{market.venueStatus}</dd></div><div><dt>Class</dt><dd>{market.assetClass ?? "Unclassified"}</dd></div>
          <div><dt>Session</dt><dd>{stats?.session.label ?? "-"}</dd></div>
          <div><dt>Mark</dt><dd>{amount(stats?.markPrice, (n) => number.format(n))}</dd></div>
          <div><dt>24h change</dt><dd className={stats?.changeBps == null ? undefined : stats.changeBps >= 0 ? styles.up : styles.down}>
            {stats?.changeBps == null ? "-" : `${stats.changeBps > 0 ? "+" : ""}${(stats.changeBps / 100).toFixed(2)}%`}</dd></div>
          <div><dt>24h volume</dt><dd>{amount(stats?.dayVolumeUsd, (n) => usd.format(n))}</dd></div>
          <div><dt>Open interest</dt><dd>{amount(stats?.openInterestBase, (n) => stats ? usd.format(n * Number(stats.markPrice)) : "-")}</dd></div>
          <div><dt>Funding APR</dt><dd>{amount(stats?.fundingRateAnnualized, (n) => `${n.toFixed(2)}%`)}</dd></div>
          <div><dt>Max leverage</dt><dd>{market.maxLeverage ? `${market.maxLeverage}x` : "-"}</dd></div>
          <div><dt>Taker / maker fee</dt><dd>{market.takerFeeBps == null ? "-" : `${market.takerFeeBps} / ${market.makerFeeBps ?? "-"} bps`}</dd></div>
          <div><dt>Margin</dt><dd>{market.isolatedOnly ? "Isolated only" : "Cross or isolated"}</dd></div></dl>
        {market.description ? <p className={styles.caption}>{market.description}</p> : null}
        {candles && candles.entries.length ? <EventOddsChart observations={[]} candles={candles.entries} />
          : <p className={styles.notice}>No finalized Phoenix candles in this window.</p>}
        {candles ? <p className={styles.caption}>Hourly candles. Sources {Array.from(new Set(candles.entries.map((bar) => bar.source))).join(", ") || candles.source}.</p> : null}
      </div>
      <div className={styles.detailMain}>
        <PhoenixBook book={book} />
        {book ? <p className={styles.caption}>Venue snapshot at {new Date(book.observedAtMs).toLocaleTimeString()} / Slot {book.slot.toLocaleString()}</p> : null}
        {market.earnings.length ? <details className={styles.rules}><summary>Reported earnings dates and sessions</summary><ul>
          {market.earnings.slice(-8).map((entry, index) => <li key={`${entry.date}:${index}`}>{entry.date} / {entry.session === "amc" ? "After market close" : entry.session === "bmo" ? "Before market open" : "Session unpublished"}</li>)}
        </ul></details> : null}
        <Link className={styles.eventLink} href={`/events?symbol=${encodeURIComponent(market.symbol)}&perp=${encodeURIComponent(market.symbol)}`}>Compare event odds and market price</Link>
      </div>
    </div> : !catalogue.loading && !catalogue.error ? <p className={styles.notice}>No matching markets.</p> : null}
    {market ? <LiquidationRiskPanel key={market.symbol} market={market} mark={stats ? Number(stats.markPrice) : null} candles={candles?.entries ?? null} /> : null}
  </section>;
}
