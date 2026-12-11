"use client";

import { InstrumentLogo } from "@/features/brand/instrument-logo";
import {
  buildMarketUniverse,
  type MarketUniverseRow,
  type UniverseClass,
  type WorkspaceEquity,
  type WorkspaceFeed,
  type WorkspaceFundingMarket,
  type WorkspaceOptionUnderlying,
  type WorkspacePerp,
  type WorkspacePerpStats,
} from "@naryx/sdk";
import Link from "next/link";
import { useMemo, useState } from "react";
import { useMarketWorkspace } from "./use-market-workspace";
import pageStyles from "./pages.module.css";
import styles from "./market-workspace.module.css";

type ClassFilter = "all" | UniverseClass;
type VenueFilter = "any" | "perp" | "base" | "xstocks" | "options" | "rates";
type SortKey = "volume" | "gainers" | "losers" | "interest" | "funding" | "leverage" | "name";

const CLASSES: readonly (readonly [ClassFilter, string])[] = [
  ["all", "All"], ["stock", "Stocks"], ["etf", "ETFs"], ["crypto", "Crypto"], ["fx", "FX"], ["commodity", "Commodities"], ["index", "Indexes"],
];
const CLASS_LABEL: Record<UniverseClass, string> = {
  stock: "Stock", etf: "ETF", crypto: "Crypto", fx: "FX", commodity: "Commodity", index: "Index",
};
const VENUES: readonly (readonly [VenueFilter, string])[] = [
  ["any", "Any venue"], ["perp", "Perpetuals"], ["base", "Base tokenized stocks"], ["xstocks", "xStocks"], ["options", "Options"], ["rates", "Funding rates"],
];
const SORTS: readonly (readonly [SortKey, string])[] = [
  ["volume", "24h volume"], ["gainers", "Top gainers"], ["losers", "Top losers"], ["interest", "Open interest"],
  ["funding", "Funding APR"], ["leverage", "Max leverage"], ["name", "Ticker"],
];
const PAGE = 60;
const usd = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 2 });

function price(value: number | null): string {
  if (value === null) return "-";
  const digits = value >= 1000 ? 2 : value >= 1 ? 4 : 6;
  return value.toLocaleString(undefined, { maximumFractionDigits: digits });
}

function percent(bps: number | null): string {
  return bps === null ? "-" : `${bps > 0 ? "+" : ""}${(bps / 100).toFixed(2)}%`;
}

function sessionPill(row: MarketUniverseRow): { label: string; className: string } | null {
  if (!row.session) return null;
  const state = row.session.state;
  if (state === "regular" || state === "open" || state === "always-open") return { label: row.session.label, className: pageStyles.pillOk };
  if (state === "pre-market" || state === "after-hours" || state === "overnight") return { label: row.session.label, className: pageStyles.pillWarn };
  return { label: row.session.label, className: pageStyles.pillBad };
}

function venueMatch(row: MarketUniverseRow, venue: VenueFilter): boolean {
  if (venue === "perp") return row.perp !== null;
  if (venue === "base") return row.baseStock !== null;
  if (venue === "xstocks") return row.xstock !== null;
  if (venue === "options") return row.optionCurrency !== null;
  if (venue === "rates") return row.rateMarkets > 0;
  return true;
}

function compare(sort: SortKey): (a: MarketUniverseRow, b: MarketUniverseRow) => number {
  const desc = (pick: (row: MarketUniverseRow) => number | null) => (a: MarketUniverseRow, b: MarketUniverseRow) =>
    (pick(b) ?? -Infinity) - (pick(a) ?? -Infinity);
  if (sort === "gainers") return desc((row) => row.changeBps);
  if (sort === "losers") return (a, b) => (a.changeBps ?? Infinity) - (b.changeBps ?? Infinity);
  if (sort === "interest") return desc((row) => row.openInterestUsd);
  if (sort === "funding") return desc((row) => row.fundingAprPercent);
  if (sort === "leverage") return desc((row) => row.maxLeverage);
  if (sort === "name") return (a, b) => a.ticker.localeCompare(b.ticker);
  return () => 0;
}

function VenueLinks({ row }: { row: MarketUniverseRow }) {
  return <span className={styles.venueLinks}>
    {row.perp ? <Link href={`/markets?view=perps&symbol=${encodeURIComponent(row.perp)}`} title={`Phoenix perpetual ${row.perp}`}>Perp</Link> : null}
    {row.baseStock ? <Link href={`/markets?view=equities&issuer=Base&symbol=${encodeURIComponent(row.baseStock)}`} title={`Base B20 ${row.baseStock}`}>Base</Link> : null}
    {row.xstock ? <Link href={`/markets?view=equities&issuer=xStocks&symbol=${encodeURIComponent(row.xstock)}`} title={`xStocks ${row.xstock}`}>xStocks</Link> : null}
    {row.optionCurrency ? <Link href={`/markets?view=options&currency=${encodeURIComponent(row.optionCurrency)}`} title={`Derive options on ${row.optionCurrency}`}>Options</Link> : null}
    {row.rateMarkets > 0 ? <Link href="/markets?view=rates" title={`${row.rateMarkets} Boros funding-rate market${row.rateMarkets === 1 ? "" : "s"}`}>Rates</Link> : null}
  </span>;
}

export function AllMarketsBoard({ baseUrl }: { baseUrl: string | null }) {
  const perps = useMarketWorkspace<WorkspaceFeed<WorkspacePerp>>(baseUrl, "/v1/workspace/perps", 120_000);
  const stats = useMarketWorkspace<WorkspaceFeed<WorkspacePerpStats>>(baseUrl, "/v1/workspace/perps/stats", 20_000);
  const baseStocks = useMarketWorkspace<WorkspaceFeed<WorkspaceEquity>>(baseUrl, "/v1/workspace/base-stocks", 300_000, 30_000);
  const xstocks = useMarketWorkspace<WorkspaceFeed<WorkspaceEquity>>(baseUrl, "/v1/workspace/equities", 300_000, 30_000);
  const options = useMarketWorkspace<WorkspaceFeed<WorkspaceOptionUnderlying>>(baseUrl, "/v1/workspace/option-underlyings", 300_000);
  const rates = useMarketWorkspace<WorkspaceFeed<WorkspaceFundingMarket>>(baseUrl, "/v1/workspace/funding-markets", 120_000);
  const [assetClass, setAssetClass] = useState<ClassFilter>("all");
  const [venue, setVenue] = useState<VenueFilter>("any");
  const [sort, setSort] = useState<SortKey>("volume");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE);

  const universe = useMemo(() => buildMarketUniverse({
    perps: perps.data?.entries, stats: stats.data?.entries, baseStocks: baseStocks.data?.entries, xstocks: xstocks.data?.entries,
    optionUnderlyings: options.data?.entries, fundingMarkets: rates.data?.entries,
  }), [perps.data, stats.data, baseStocks.data, xstocks.data, options.data, rates.data]);

  const counts = useMemo(() => {
    const result = new Map<ClassFilter, number>([["all", universe.length]]);
    for (const row of universe) result.set(row.assetClass, (result.get(row.assetClass) ?? 0) + 1);
    return result;
  }, [universe]);

  const needle = query.trim().toLowerCase();
  const visible = useMemo(() => universe
    .filter((row) => (assetClass === "all" || row.assetClass === assetClass) && venueMatch(row, venue)
      && (!needle || row.ticker.toLowerCase().includes(needle) || row.name.toLowerCase().includes(needle)))
    .sort(compare(sort)), [universe, assetClass, venue, needle, sort]);

  const volume = universe.reduce((total, row) => total + (row.dayVolumeUsd ?? 0), 0);
  const interest = universe.reduce((total, row) => total + (row.openInterestUsd ?? 0), 0);
  const listings = universe.reduce((total, row) => total + row.venues, 0);
  const sources = [
    ["Phoenix perpetuals", perps], ["Phoenix stats", stats], ["Base tokenized stocks", baseStocks], ["xStocks", xstocks],
    ["Derive options", options], ["Boros rates", rates],
  ] as const;
  const failed = sources.filter(([, source]) => source.error).map(([label]) => label);
  const loading = sources.some(([, source]) => source.loading);

  return <section className={styles.panel} aria-labelledby="all-markets-title">
    <div className={styles.panelHead}>
      <h2 id="all-markets-title">All markets</h2>
      <span>Stocks, ETFs, crypto, FX, commodities and indexes across perpetuals, tokenized stocks, options and rates</span>
    </div>
    <dl className={styles.stats}>
      <div><dt>Instruments</dt><dd>{universe.length.toLocaleString()}</dd></div>
      <div><dt>Venue listings</dt><dd>{listings.toLocaleString()}</dd></div>
      <div><dt>Perp 24h volume</dt><dd>{volume ? usd.format(volume) : "-"}</dd></div>
      <div><dt>Perp open interest</dt><dd>{interest ? usd.format(interest) : "-"}</dd></div>
    </dl>
    <div className={styles.segments} role="group" aria-label="Asset class">
      {CLASSES.map(([id, label]) => <button key={id} type="button" aria-pressed={assetClass === id}
        onClick={() => { setAssetClass(id); setLimit(PAGE); }}>{label} <span className={styles.count}>{(counts.get(id) ?? 0).toLocaleString()}</span></button>)}
    </div>
    <div className={styles.catalogueTools}>
      <label className={styles.field}>Find <input value={query} maxLength={40} placeholder="NVDA, gold, EURUSD, bitcoin"
        onChange={(event) => { setQuery(event.target.value); setLimit(PAGE); }} /></label>
      <label className={styles.field}>Tradable on <select value={venue} onChange={(event) => { setVenue(event.target.value as VenueFilter); setLimit(PAGE); }}>
        {VENUES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select></label>
      <label className={styles.field}>Sort by <select value={sort} onChange={(event) => setSort(event.target.value as SortKey)}>
        {SORTS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select></label>
    </div>
    {loading && universe.length === 0 ? <p className={styles.notice}>Reading every market catalogue</p> : null}
    {failed.length ? <p className={styles.notice}>Unavailable right now: {failed.join(", ")}. Rows from other venues are still shown.</p> : null}
    {visible.length ? <div className={pageStyles.scroll}><table className={pageStyles.table}>
      <thead><tr>
        <th>Instrument</th><th>Class</th><th>Session</th><th className={pageStyles.num}>Price</th><th className={pageStyles.num}>24h</th>
        <th className={pageStyles.num}>24h volume</th><th className={pageStyles.num}>Open interest</th><th className={pageStyles.num}>Funding APR</th>
        <th className={pageStyles.num}>Max leverage</th><th>Trade on</th>
      </tr></thead>
      <tbody>{visible.slice(0, limit).map((row) => {
        const pill = sessionPill(row);
        return <tr key={row.ticker}>
          <td><span className={styles.instrument}><InstrumentLogo symbol={row.ticker} url={row.iconUrl} size={22} />
            <span><strong>{row.ticker}</strong><span className={pageStyles.cellDetail}>{row.name}</span></span></span></td>
          <td>{CLASS_LABEL[row.assetClass]}</td>
          <td>{pill ? <span className={pill.className}>{pill.label}</span> : <span className={pageStyles.dim}>-</span>}</td>
          <td className={pageStyles.num}>{price(row.price)}</td>
          <td className={`${pageStyles.num} ${row.changeBps === null ? "" : row.changeBps >= 0 ? styles.up : styles.down}`}>{percent(row.changeBps)}</td>
          <td className={pageStyles.num}>{row.dayVolumeUsd === null ? "-" : usd.format(row.dayVolumeUsd)}</td>
          <td className={pageStyles.num}>{row.openInterestUsd === null ? "-" : usd.format(row.openInterestUsd)}</td>
          <td className={pageStyles.num}>{row.fundingAprPercent === null ? "-" : `${row.fundingAprPercent.toFixed(2)}%`}</td>
          <td className={pageStyles.num}>{row.maxLeverage === null ? "-" : `${row.maxLeverage}x`}</td>
          <td><VenueLinks row={row} /></td>
        </tr>;
      })}</tbody>
    </table></div> : !loading ? <p className={styles.notice}>No instruments match these filters.</p> : null}
    {visible.length > limit ? <div className={styles.actionRow}>
      <button type="button" onClick={() => setLimit(limit + PAGE)}>Show {Math.min(PAGE, visible.length - limit)} more of {(visible.length - limit).toLocaleString()}</button>
    </div> : null}
    <p className={styles.caption}>Prices, 24h change, volume, open interest and funding come from Phoenix perpetuals, falling back to Derive spot for option-only
      underlyings. Sessions follow each venue&apos;s published calendar. Reference data only; tokenized stocks are not offered to US persons.</p>
  </section>;
}
