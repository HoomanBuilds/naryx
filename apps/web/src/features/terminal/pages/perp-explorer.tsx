"use client";

import { InstrumentLogo } from "@/features/brand/instrument-logo";
import type { WorkspaceFeed, WorkspacePerp, WorkspacePerpContext, WorkspacePerpStats } from "@naryx/sdk";
import { useEffect, useRef, useState } from "react";
import { MarketChart } from "./market-chart";
import { LiquidationRiskPanel } from "./liquidation-risk-panel";
import { StandalonePerpTicket } from "./standalone-perp-ticket";
import { useMarketWorkspace } from "./use-market-workspace";
import { PhoenixMarketPanel } from "./phoenix-market-panel";
import desk from "./perp-explorer.module.css";

const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 6 });
const usd = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD", currencyDisplay: "narrowSymbol", notation: "compact", maximumFractionDigits: 2 });

function amount(value: string | null | undefined, format: (n: number) => string): string {
  const parsed = value === null || value === undefined ? NaN : Number(value);
  return Number.isFinite(parsed) ? format(parsed) : "-";
}

function change(bps: number | null | undefined) {
  return bps == null ? "-" : `${bps > 0 ? "+" : ""}${(bps / 100).toFixed(2)}%`;
}

export function PerpExplorer({ baseUrl, initialSymbol = null, solanaSelected }: {
  baseUrl: string | null; initialSymbol?: string | null; solanaSelected: boolean;
}) {
  const catalogue = useMarketWorkspace<WorkspaceFeed<WorkspacePerp>>(baseUrl, "/v1/workspace/perps", 90_000);
  const statsFeed = useMarketWorkspace<WorkspaceFeed<WorkspacePerpStats>>(baseUrl, "/v1/workspace/perps/stats", 20_000);
  const [query, setQuery] = useState("");
  const [assetClass, setAssetClass] = useState("all");
  const [selected, select] = useState<string | null>(initialSymbol);
  const entries = catalogue.data?.entries ?? [];
  const statsBySymbol = new Map((statsFeed.data?.entries ?? []).map((row) => [row.symbol, row]));
  const classes = [...new Set(entries.map((item) => item.assetClass ?? "unclassified"))].sort();
  const visible = entries.filter((item) => (assetClass === "all" || (item.assetClass ?? "unclassified") === assetClass)
    && `${item.symbol} ${item.name}`.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) => Number(statsBySymbol.get(b.symbol)?.dayVolumeUsd ?? 0) - Number(statsBySymbol.get(a.symbol)?.dayVolumeUsd ?? 0));
  const market = entries.find((item) => item.symbol === selected) ?? visible[0];
  const details = useMarketWorkspace<WorkspacePerpContext>(baseUrl, market ? `/v1/workspace/perps/${encodeURIComponent(market.symbol)}` : null, 24_000);
  const stats = market ? statsBySymbol.get(market.symbol) ?? null : null;
  const book = details.data?.book ?? null;
  const candles = details.data?.candles ?? null;
  const [picking, setPicking] = useState(false);
  const picker = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!picking) return;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !picker.current?.contains(event.target as Node)) setPicking(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", close); };
  }, [picking]);
  const up = stats?.changeBps == null ? undefined : stats.changeBps >= 0 ? desk.up : desk.down;

  return <section className={desk.grid} aria-labelledby="phoenix-market-title">
    <h2 id="phoenix-market-title" className={desk.hidden}>Perpetual markets</h2>
    {market ? <>
      <header className={desk.bar}>
        <div className={desk.picker} ref={picker}>
          <button type="button" className={desk.identity} aria-expanded={picking} onClick={() => setPicking(!picking)}>
            <InstrumentLogo key={market.symbol} symbol={market.symbol} url={market.iconUrl ?? null} size={28} />
            <span><strong>{market.symbol}-PERP</strong><span>{market.name}</span></span>
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" strokeWidth="1.4" /></svg>
          </button>
          {picking ? <div className={desk.list} aria-label="Perpetual markets">
        <div className={desk.listTools}>
          <input value={query} maxLength={100} onChange={(e) => setQuery(e.target.value)} placeholder="Search markets" aria-label="Search markets" />
          <select value={assetClass} onChange={(e) => setAssetClass(e.target.value)} aria-label="Asset class">
            <option value="all">All</option>{classes.map((value) => <option key={value} value={value}>{value}</option>)}
          </select>
        </div>
        <div className={desk.listHead}><span>Market</span><span>Mark</span><span>24h</span></div>
        <div className={desk.rows} role="listbox" aria-label="Markets">
          {visible.map((item) => { const row = statsBySymbol.get(item.symbol);
            return <button key={item.symbol} type="button" role="option" aria-selected={item.symbol === market?.symbol} className={desk.row} onClick={() => { select(item.symbol); setPicking(false); }}>
              <span className={desk.rowName}><InstrumentLogo symbol={item.symbol} url={item.iconUrl ?? null} size={18} /><span><strong>{item.symbol}</strong><small>{item.maxLeverage ? `${item.maxLeverage}x` : item.assetClass}</small></span></span>
              <span>{amount(row?.markPrice, (n) => number.format(n))}</span>
              <span className={row?.changeBps == null ? undefined : row.changeBps >= 0 ? desk.up : desk.down}>{change(row?.changeBps)}</span>
            </button>; })}
          {!visible.length && !catalogue.loading ? <p className={desk.empty}>{catalogue.error ? "Phoenix market data is unavailable." : "No matching markets."}</p> : null}
          {catalogue.loading && !entries.length ? <p className={desk.empty}>Loading markets</p> : null}
        </div>
      </div> : null}
        </div>
        <dl className={desk.facts}>
          <div><dt>Mark</dt><dd className={desk.mark}>{amount(stats?.markPrice, (n) => number.format(n))}</dd></div>
          <div><dt>Oracle</dt><dd>{amount(stats?.oraclePrice, (n) => number.format(n))}</dd></div>
          <div><dt>24h change</dt><dd className={up}>{change(stats?.changeBps)}</dd></div>
          <div><dt>24h volume</dt><dd>{amount(stats?.dayVolumeUsd, (n) => usd.format(n))}</dd></div>
          <div><dt>Open interest</dt><dd>{amount(stats?.openInterestBase, (n) => stats ? usd.format(n * Number(stats.markPrice)) : "-")}</dd></div>
          <div><dt>Funding APR</dt><dd className={stats?.fundingRateAnnualized == null ? undefined : Number(stats.fundingRateAnnualized) >= 0 ? desk.up : desk.down}>{amount(stats?.fundingRateAnnualized, (n) => `${n.toFixed(2)}%`)}</dd></div>
          <div><dt>Max leverage</dt><dd>{market.maxLeverage ? `${market.maxLeverage}x` : "-"}</dd></div>
          <div><dt>Session</dt><dd>{stats?.session.label ?? "-"}</dd></div>
        </dl>
      </header>
      <section className={desk.chart} aria-label={`${market.symbol} price`}>
        {candles && candles.entries.length ? <MarketChart key={market.symbol} symbol={market.symbol} title={`${market.symbol} perpetual reference`} candles={candles.entries} source={Array.from(new Set(candles.entries.map((bar) => bar.source))).join(", ") || candles.source} />
          : <p className={desk.empty}>{details.error ? "Phoenix market data is unavailable or stale." : details.loading ? "Loading candles" : "No finalized candles in this window."}</p>}
      </section>
      <div className={desk.side}><PhoenixMarketPanel book={book} symbol={market.symbol} /></div>
      <div className={desk.risk}>
        {solanaSelected && market.symbol === "SOL" ? <StandalonePerpTicket baseUrl={baseUrl} /> : null}
        <LiquidationRiskPanel key={market.symbol} market={market} mark={stats ? Number(stats.markPrice) : null} candles={candles?.entries ?? null} /></div>
    </> : null}
  </section>;
}
