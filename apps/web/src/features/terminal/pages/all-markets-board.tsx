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
import { useMemo, useState, type CSSProperties } from "react";
import { useMarketWorkspace } from "./use-market-workspace";
import styles from "./market-workspace.module.css";
import board from "./all-markets-board.module.css";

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
const usd = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD", currencyDisplay: "narrowSymbol", notation: "compact", maximumFractionDigits: 2 });

function price(value: number | null): string {
  if (value === null) return "-";
  const digits = value >= 1000 ? 2 : value >= 1 ? 4 : 6;
  return value.toLocaleString(undefined, { maximumFractionDigits: digits });
}

function percent(bps: number | null): string {
  return bps === null ? "-" : `${bps > 0 ? "+" : ""}${(bps / 100).toFixed(2)}%`;
}

function sessionTone(row: MarketUniverseRow): "open" | "extended" | "closed" | null {
  if (!row.session) return null;
  const state = row.session.state;
  if (state === "regular" || state === "open" || state === "always-open") return "open";
  if (state === "pre-market" || state === "after-hours" || state === "overnight") return "extended";
  return "closed";
}

function tint(color: string | null | undefined): CSSProperties {
  return { "--tint": color && /^#[0-9a-f]{6}$/i.test(color) ? color : "#8a919e" } as CSSProperties;
}

function perpHref(row: MarketUniverseRow): string {
  return row.perp ? `/markets?view=perps&symbol=${encodeURIComponent(row.perp)}` : `/markets?view=equities&symbol=${encodeURIComponent(row.ticker)}`;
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
  return <span className={board.venues}>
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
  const colors = useMemo(() => new Map((perps.data?.entries ?? []).map((perp) => [perp.symbol, perp.displayColor])), [perps.data]);
  const movers = useMemo(() => universe
    .filter((row) => row.perp !== null && row.changeBps !== null && (row.dayVolumeUsd ?? 0) >= 250_000)
    .sort((a, b) => Math.abs(b.changeBps!) - Math.abs(a.changeBps!))
    .slice(0, 6), [universe]);
  const loading = sources.some(([, source]) => source.loading);

  return <section className={board.board} aria-labelledby="all-markets-title">
    <header className={board.head}>
      <div>
        <h2 id="all-markets-title">Every market, one board</h2>
        <p>Stocks, ETFs, crypto, FX, commodities and indexes, with every venue that lists them.</p>
      </div>
      <dl className={board.stats}>
        <div><dt>Instruments</dt><dd>{universe.length ? universe.length.toLocaleString() : "-"}</dd></div>
        <div><dt>Venue listings</dt><dd>{listings ? listings.toLocaleString() : "-"}</dd></div>
        <div><dt>Perp volume, 24h</dt><dd>{volume ? usd.format(volume) : "-"}</dd></div>
        <div><dt>Open interest</dt><dd>{interest ? usd.format(interest) : "-"}</dd></div>
      </dl>
    </header>
    {movers.length ? <section className={board.movers} aria-label="Biggest moves today">
      {movers.map((row) => <Link key={row.ticker} href={perpHref(row)} className={board.mover} style={tint(row.perp ? colors.get(row.perp) : null)}>
        <span className={board.moverTop}>
          <InstrumentLogo symbol={row.ticker} url={row.iconUrl} size={28} />
          <span><strong>{row.ticker}</strong><small>{row.name}</small></span>
        </span>
        <span className={board.moverPrice}>{price(row.price)}</span>
        <span className={row.changeBps! >= 0 ? styles.up : styles.down}>{percent(row.changeBps)} today</span>
      </Link>)}
    </section> : null}
    <div className={board.controls}>
    <div className={board.classes} role="group" aria-label="Asset class">
      {CLASSES.map(([id, label]) => <button key={id} type="button" aria-pressed={assetClass === id}
        onClick={() => { setAssetClass(id); setLimit(PAGE); }}>{label} <span>{(counts.get(id) ?? 0).toLocaleString()}</span></button>)}
    </div>
    <div className={board.tools}>
      <label className={board.search}><span className={board.srOnly}>Find</span><input value={query} maxLength={40} placeholder="NVDA, gold, EURUSD, bitcoin"
        onChange={(event) => { setQuery(event.target.value); setLimit(PAGE); }} /></label>
      <label className={board.select}><span>Venue</span><select value={venue} onChange={(event) => { setVenue(event.target.value as VenueFilter); setLimit(PAGE); }}>
        {VENUES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select></label>
      <label className={board.select}><span>Sort</span><select value={sort} onChange={(event) => setSort(event.target.value as SortKey)}>
        {SORTS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select></label>
    </div>
    </div>
    {loading && universe.length === 0 ? <p className={board.notice}>Reading every market catalogue</p> : null}
    {failed.length ? <p className={board.notice}>Unavailable right now: {failed.join(", ")}. Rows from other venues are still shown.</p> : null}
    {visible.length ? <div className={board.tableWrap}><table className={board.table}>
      <thead><tr>
        <th>Instrument</th><th>Class</th><th>Session</th><th className={board.num}>Price</th><th className={board.num}>24h</th>
        <th className={board.num}>24h volume</th><th className={board.num}>Open interest</th><th className={board.num}>Funding APR</th>
        <th className={board.num}>Max leverage</th><th>Trade on</th>
      </tr></thead>
      <tbody>{visible.slice(0, limit).map((row) => {
        const tone = sessionTone(row);
        return <tr key={row.ticker}>
          <td><Link href={perpHref(row)} className={board.instrument}><InstrumentLogo symbol={row.ticker} url={row.iconUrl} size={28} />
            <span><strong>{row.ticker}</strong><small>{row.name}</small></span></Link></td>
          <td className={board.dim}>{CLASS_LABEL[row.assetClass]}</td>
          <td>{tone && row.session ? <span className={board.session} data-tone={tone}>{row.session.label}</span> : <span className={board.dim}>-</span>}</td>
          <td className={board.num}>{price(row.price)}</td>
          <td className={`${board.num} ${row.changeBps === null ? "" : row.changeBps >= 0 ? styles.up : styles.down}`}>{percent(row.changeBps)}</td>
          <td className={board.num}>{row.dayVolumeUsd === null ? "-" : usd.format(row.dayVolumeUsd)}</td>
          <td className={board.num}>{row.openInterestUsd === null ? "-" : usd.format(row.openInterestUsd)}</td>
          <td className={board.num}>{row.fundingAprPercent === null ? "-" : `${row.fundingAprPercent.toFixed(2)}%`}</td>
          <td className={board.num}>{row.maxLeverage === null ? "-" : `${row.maxLeverage}x`}</td>
          <td><VenueLinks row={row} /></td>
        </tr>;
      })}</tbody>
    </table></div> : !loading ? <p className={board.notice}>No instruments match these filters.</p> : null}
    {visible.length > limit ? <div className={board.more}>
      <button type="button" onClick={() => setLimit(limit + PAGE)}>Show {Math.min(PAGE, visible.length - limit)} more of {(visible.length - limit).toLocaleString()}</button>
    </div> : null}
    <p className={board.caption}>Prices, 24h change, volume, open interest and funding come from Phoenix perpetuals, falling back to Derive spot for option-only
      underlyings. Sessions follow each venue&apos;s published calendar. Reference data only; tokenized stocks are not offered to US persons.</p>
  </section>;
}
