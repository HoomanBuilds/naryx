"use client";

import type { WorkspaceFeed, WorkspaceFundingMarket } from "@naryx/sdk";
import Link from "next/link";
import { useMemo, useState } from "react";
import { useMarketWorkspace } from "./use-market-workspace";
import styles from "./funding-rate-markets.module.css";

type Kind = "all" | "funding" | "spread";
type SortKey = "market" | "type" | "maturity" | "mark" | "mid" | "floating" | "spread" | "settlement";
type Sort = { key: SortKey; desc: boolean };

const KINDS: readonly (readonly [Kind, string])[] = [["all", "All"], ["funding", "Funding rate"], ["spread", "Funding spread"]];
const COLUMNS: readonly (readonly [SortKey, string, boolean])[] = [
  ["market", "Market", false], ["type", "Type", false], ["maturity", "Maturity", false], ["mark", "Mark APR", true], ["mid", "Mid APR", true],
  ["floating", "Floating APR", true], ["spread", "Implied - floating", true], ["settlement", "Next settlement", true],
];
const DAY = 86_400_000;
const dayFormat = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const stampFormat = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const fullFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });

function rate(value: string | null): number | null {
  if (value === null || value.trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function implied(row: WorkspaceFundingMarket): number | null {
  const mark = rate(row.markApr);
  const floating = rate(row.floatingApr);
  return mark === null || floating === null ? null : mark - floating;
}

function label(row: WorkspaceFundingMarket): string {
  return row.name.replace(/\s+\d{1,2} [A-Za-z]{3} \d{4}$/, "").replace(/\bxyz:/g, "");
}

function percent(value: number | null, signed = false): string {
  if (value === null) return "-";
  return `${signed && value > 0 ? "+" : ""}${(value * 100).toFixed(2)}%`;
}

function interval(seconds: number | null): string {
  if (!seconds) return "-";
  return seconds % 3_600 === 0 ? `${seconds / 3_600}h` : `${Math.round(seconds / 60)}m`;
}

function settlement(value: number | null, reference: number): string {
  if (value === null) return "-";
  return new Date(value).toDateString() === new Date(reference).toDateString() ? timeFormat.format(value) : stampFormat.format(value);
}

function pick(row: WorkspaceFundingMarket, key: SortKey): number | string | null {
  if (key === "market") return label(row);
  if (key === "type") return row.spread ? 1 : 0;
  if (key === "maturity") return row.maturityAtMs;
  if (key === "mark") return rate(row.markApr);
  if (key === "mid") return rate(row.midApr);
  if (key === "floating") return rate(row.floatingApr);
  if (key === "spread") return implied(row);
  return row.nextSettlementAtMs;
}

function compare({ key, desc }: Sort) {
  return (a: WorkspaceFundingMarket, b: WorkspaceFundingMarket) => {
    const left = pick(a, key);
    const right = pick(b, key);
    if (left === null || right === null) return left === right ? 0 : left === null ? 1 : -1;
    const order = typeof left === "string" ? left.localeCompare(String(right)) : left - (right as number);
    return (desc ? -order : order) || a.maturityAtMs - b.maturityAtMs;
  };
}

function Signed({ value, signed }: { value: number | null; signed?: boolean }) {
  return <span className={!signed || value === null || value === 0 ? undefined : value > 0 ? styles.up : styles.down}>{percent(value, signed)}</span>;
}

export function FundingRateMarkets({ baseUrl }: { baseUrl: string | null }) {
  const source = useMarketWorkspace<WorkspaceFeed<WorkspaceFundingMarket> & { complete: boolean }>(baseUrl, "/v1/workspace/funding-markets", 45_000);
  const [query, setQuery] = useState("");
  const [selected, select] = useState<number | null>(null);
  const [kind, setKind] = useState<Kind>("all");
  const [sort, setSort] = useState<Sort>({ key: "maturity", desc: false });
  const entries = source.data?.entries;
  const observed = source.data?.observedAtMs ?? 0;
  const term = query.trim().toLowerCase();
  const counts = useMemo(() => {
    const all = entries ?? [];
    const spreads = all.filter((row) => row.spread).length;
    return { all: all.length, funding: all.length - spreads, spread: spreads } satisfies Record<Kind, number>;
  }, [entries]);
  const markets = useMemo(() => (entries ?? [])
    .filter((row) => (kind === "all" || row.spread === (kind === "spread"))
      && [row.name, row.symbol, row.underlying, row.fundingSource].some((item) => item?.toLowerCase().includes(term)))
    .sort(compare(sort)), [entries, kind, term, sort]);
  const market = markets.find((row) => row.id === selected) ?? markets[0];
  const symbol = market?.underlying?.toUpperCase() ?? "";
  const toggle = (key: SortKey, numeric: boolean) => setSort((current) => current.key === key
    ? { key, desc: !current.desc } : { key, desc: numeric });

  return <section className={styles.board} aria-labelledby="funding-rates-title">
    <header className={styles.head}>
      <div>
        <h2 id="funding-rates-title">Funding rates and spreads</h2>
        <p>Dated funding-rate markets on {source.data?.source ?? "Pendle Boros"}, Arbitrum. Implied APR against the live floating rate.</p>
      </div>
    </header>
    <div className={styles.controls}>
      <div className={styles.kinds} role="group" aria-label="Market type">
        {KINDS.map(([id, text]) => <button key={id} type="button" aria-pressed={kind === id} onClick={() => setKind(id)}>
          {text} <span>{counts[id].toLocaleString()}</span></button>)}
      </div>
      <div className={styles.tools}>
        <span className={styles.meta}>{source.data ? <>{markets.length.toLocaleString()} of {counts.all.toLocaleString()} markets<i />Fetched {timeFormat.format(observed)}</> : null}</span>
        <label className={styles.search}><span className={styles.srOnly}>Source or asset</span>
          <input value={query} maxLength={80} onChange={(event) => setQuery(event.target.value)} placeholder="BTC, ETH, Hyperliquid" /></label>
      </div>
    </div>
    {source.loading ? <p className={styles.notice}>Reading funding-rate markets</p> : null}
    {source.error ? <p className={styles.notice}>The Boros catalogue is unavailable or stale.</p> : null}
    {source.data?.complete === false ? <p className={styles.notice}>Showing the first pages of the Boros catalogue.</p> : null}
    {source.data && !market ? <p className={styles.notice}>No matching dated markets.</p> : null}
    {market && source.data ? <div className={styles.layout}>
      <div className={styles.tableWrap}><table className={styles.table}>
        <thead><tr>{COLUMNS.map(([key, text, numeric]) => <th key={key} className={numeric ? styles.num : undefined}
          aria-sort={sort.key === key ? sort.desc ? "descending" : "ascending" : "none"}>
          <button type="button" className={styles.sort} data-active={sort.key === key || undefined} data-desc={sort.desc || undefined}
            onClick={() => toggle(key, numeric)}>{text}</button>
        </th>)}</tr></thead>
        <tbody>{markets.map((row) => {
          const days = Math.max(0, Math.ceil((row.maturityAtMs - observed) / DAY));
          const active = row.id === market.id;
          return <tr key={row.id} className={active ? styles.selected : undefined} onClick={() => select(row.id)}>
            <td><button type="button" className={styles.market} onClick={() => select(row.id)} aria-pressed={active}>{label(row)}</button></td>
            <td className={styles.dim}>{row.spread ? "Spread" : "Funding"}</td>
            <td>{dayFormat.format(row.maturityAtMs)} <span className={styles.faint}>{days}d</span></td>
            <td className={styles.num}><Signed value={rate(row.markApr)} /></td>
            <td className={styles.num}><Signed value={rate(row.midApr)} /></td>
            <td className={styles.num}><Signed value={rate(row.floatingApr)} /></td>
            <td className={styles.num}><Signed value={implied(row)} signed /></td>
            <td className={`${styles.num} ${styles.dim}`}>{settlement(row.nextSettlementAtMs, observed)}</td>
          </tr>;
        })}</tbody>
      </table></div>
      <aside className={styles.detail} aria-label={`${label(market)} detail`}>
        <div className={styles.detailHead}>
          <h3>{label(market)}</h3>
          <p>{market.symbol}</p>
        </div>
        <dl className={styles.figures}>
          <div><dt>Mark APR</dt><dd><Signed value={rate(market.markApr)} /></dd></div>
          <div><dt>Floating APR</dt><dd><Signed value={rate(market.floatingApr)} /></dd></div>
        </dl>
        <dl className={styles.facts}>
          <div><dt>Reference</dt><dd>{market.fundingSource ?? market.name}</dd></div>
          <div><dt>Type</dt><dd>{market.spread ? "Funding spread" : "Funding rate"}</dd></div>
          <div><dt>Mid APR</dt><dd className={styles.mono}><Signed value={rate(market.midApr)} /></dd></div>
          <div><dt>Implied - floating</dt><dd className={styles.mono}><Signed value={implied(market)} signed /></dd></div>
          <div><dt>Maturity</dt><dd>{fullFormat.format(market.maturityAtMs)}</dd></div>
          <div><dt>Settlement interval</dt><dd>{interval(market.settlementSeconds)}</dd></div>
          <div><dt>Next settlement</dt><dd>{market.nextSettlementAtMs === null ? "Unpublished" : fullFormat.format(market.nextSettlementAtMs)}</dd></div>
          <div><dt>Contract</dt><dd className={styles.mono}>{market.address.slice(0, 6)}...{market.address.slice(-4)}</dd></div>
        </dl>
        <div className={styles.actions}>
          <a href={`https://arbiscan.io/address/${market.address}`} target="_blank" rel="noreferrer">View market contract</a>
          {/^[A-Z0-9.-]{1,16}$/.test(symbol) ? <Link href={`/events?symbol=${encodeURIComponent(symbol)}`}>Related events</Link> : null}
        </div>
      </aside>
    </div> : null}
    {source.data ? <p className={styles.caption}>Values fetched {fullFormat.format(observed)}. Implied minus floating is mark APR less the current floating
      rate. Rates shown for discovery.</p> : null}
  </section>;
}
