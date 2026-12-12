"use client";

import type { WorkspaceFeed, WorkspaceOption, WorkspaceOptionTicker, WorkspaceOptionUnderlying } from "@naryx/sdk";
import Link from "next/link";
import { useEffect, useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import { formatUnits, parseUnits } from "viem";
import { useMarketWorkspace } from "./use-market-workspace";
import styles from "./option-market-board.module.css";

type Network = "reference" | "testnet";
type Side = "all" | "call" | "put";
type ListedOption = WorkspaceOption & { sizeIncrement?: string | null; maximumAmount?: string | null };
type OptionPage = WorkspaceFeed<ListedOption> & { pages: number };
type Catalogue = { entries: ListedOption[]; pages: number; loadedPages: number };
type Strike = { strike: string; value: number; call: ListedOption | null; put: ListedOption | null };

const MAX_PAGES = 12;
const STRIKE_WINDOW = 8;
const PREFERRED = ["BTC", "ETH", "SOL"];
const SIDES: readonly (readonly [Side, string])[] = [["all", "Calls and puts"], ["call", "Calls"], ["put", "Puts"]];

function priceAtoms(value: string | null | undefined) {
  return value && /^(?:0|[1-9]\d{0,17})(?:\.\d{1,18})?$/.test(value) ? parseUnits(value, 18) : null;
}

function decimal(value: string | null | undefined, digits?: number): string | null {
  if (value === null || value === undefined) return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  const places = digits ?? (Math.abs(number) >= 0.01 || number === 0 ? 2 : 4);
  return number.toLocaleString(undefined, { minimumFractionDigits: places, maximumFractionDigits: places });
}

function strikeText(value: string) {
  return Number(value).toLocaleString(undefined, { maximumFractionDigits: 4 });
}

function expiryLabel(ms: number, withYear = false) {
  return new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short", ...(withYear ? { year: "numeric" } : {}), timeZone: "UTC" });
}

function daysLeft(ms: number, now: number) {
  const days = (ms - now) / 86_400_000;
  return days < 1 ? `${Math.max(0, Math.round(days * 24))}h` : `${Math.round(days)}d`;
}

function Value({ children }: { children: string | null }) {
  return children === null ? <span className={styles.dim}>-</span> : <>{children}</>;
}

function useOptionCatalogue(baseUrl: string | null, currency: string, network: Network) {
  const base = baseUrl ? baseUrl.replace(/\/$/, "") : null;
  const key = base && currency ? `${base}/v1/workspace/options?${new URLSearchParams({ currency, network })}` : null;
  const [result, setResult] = useState<{ key: string; data: Catalogue | null; error: string | null } | null>(null);

  useEffect(() => {
    if (key === null || base === null) return;
    const controller = new AbortController();
    let pending = false;
    const read = async (page: number) => {
      const query = new URLSearchParams({ currency, page: String(page), network });
      const response = await fetch(`${base}/v1/workspace/options?${query}`, { cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]) });
      if (!response.ok) throw new Error("Source unavailable");
      return await response.json() as OptionPage;
    };
    async function load() {
      if (pending || controller.signal.aborted) return;
      pending = true;
      try {
        const first = await read(1);
        const total = Math.min(Math.max(first.pages, 1), MAX_PAGES);
        const rest = await Promise.allSettled(Array.from({ length: total - 1 }, (_, index) => read(index + 2)));
        const pages = [first, ...rest.flatMap((item) => item.status === "fulfilled" ? [item.value] : [])];
        const entries = [...new Map(pages.flatMap((page) => page.entries).map((row) => [row.id, row])).values()];
        if (!controller.signal.aborted) {
          setResult({ key: key!, data: { entries, pages: first.pages, loadedPages: pages.length }, error: pages.length < total ? "Some pages are unavailable" : null });
        }
      } catch {
        if (!controller.signal.aborted) setResult((previous) => ({ key: key!, data: previous?.key === key ? previous.data : null, error: "Source unavailable" }));
      } finally {
        pending = false;
      }
    }
    void load();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, 90_000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [key, base, currency, network]);

  if (!base) return { data: null, error: "The terminal market API is not configured.", loading: false };
  if (key === null) return { data: null, error: null, loading: false };
  if (result?.key !== key) return { data: null, error: null, loading: true };
  return { data: result.data, error: result.error, loading: false };
}

function tickerPath(option: ListedOption | null, network: Network, enabled: boolean) {
  return option && option.active && enabled ? `/v1/workspace/options/${encodeURIComponent(option.id)}?network=${network}` : null;
}

function ChainRow({ row, side, spot, selected, network, baseUrl, onSelect }: {
  row: Strike; side: Side; spot: number | null; selected: string | null; network: Network; baseUrl: string | null; onSelect: (id: string) => void;
}) {
  const call = useMarketWorkspace<WorkspaceOptionTicker>(baseUrl, tickerPath(row.call, network, side !== "put"), 30_000).data;
  const put = useMarketWorkspace<WorkspaceOptionTicker>(baseUrl, tickerPath(row.put, network, side !== "call"), 30_000).data;
  const callSelected = row.call !== null && row.call.id === selected;
  const putSelected = row.put !== null && row.put.id === selected;
  const callItm = spot !== null && row.value < spot;
  const putItm = spot !== null && row.value > spot;
  const pick = (option: ListedOption | null) => () => { if (option) onSelect(option.id); };
  const keys = (option: ListedOption | null) => (event: KeyboardEvent) => {
    if (option && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); onSelect(option.id); }
  };
  const target = (option: ListedOption | null) => option
    ? { tabIndex: 0, role: "button", "aria-label": `Select ${option.id}`, "aria-pressed": option.id === selected, onKeyDown: keys(option) }
    : {};
  const cell = (value: string | null, itm: boolean, picked: boolean, option: ListedOption | null, focus = false) =>
    <td className={styles.num} data-itm={itm || undefined} data-picked={picked || undefined} data-empty={!option || undefined}
      onClick={pick(option)} {...(focus ? target(option) : {})}><Value>{value}</Value></td>;

  if (side !== "all") {
    const option = side === "call" ? row.call : row.put;
    const book = side === "call" ? call : put;
    const itm = side === "call" ? callItm : putItm;
    const picked = side === "call" ? callSelected : putSelected;
    if (!option) return null;
    return <tr className={styles.row} data-selected={picked || undefined} onClick={pick(option)}>
      <td className={`${styles.num} ${styles.strike}`} {...target(option)}>{strikeText(row.strike)}</td>
      {[book?.bidSize ?? null, decimal(book?.bid), decimal(book?.ask), book?.askSize ?? null, decimal(book?.mark),
        decimal(book?.delta, 3), decimal(book?.gamma, 6), decimal(book?.vega, 2), decimal(book?.theta, 2)].map((value, index) =>
        <td key={index} className={styles.num} data-itm={itm || undefined}><Value>{value}</Value></td>)}
    </tr>;
  }

  return <tr className={styles.row} data-selected={callSelected || putSelected || undefined}>
    {cell(decimal(call?.delta, 3), callItm, callSelected, row.call)}
    {cell(decimal(call?.mark), callItm, callSelected, row.call)}
    {cell(decimal(call?.bid), callItm, callSelected, row.call)}
    {cell(decimal(call?.ask), callItm, callSelected, row.call, true)}
    <td className={`${styles.num} ${styles.strike}`}>{strikeText(row.strike)}</td>
    {cell(decimal(put?.bid), putItm, putSelected, row.put, true)}
    {cell(decimal(put?.ask), putItm, putSelected, row.put)}
    {cell(decimal(put?.mark), putItm, putSelected, row.put)}
    {cell(decimal(put?.delta, 3), putItm, putSelected, row.put)}
  </tr>;
}

function SpotRow({ spot, columns }: { spot: number | null; columns: number }) {
  return <tr className={styles.spotRow} aria-hidden="true"><td colSpan={columns}><span>Index {spot === null ? "-" : decimal(String(spot))}</span></td></tr>;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return <div className={styles.kv}><dt>{label}</dt><dd>{children}</dd></div>;
}

function OptionDetails({ baseUrl, option, network }: { baseUrl: string | null; option: ListedOption; network: Network }) {
  const { data: book, loading, error } = useMarketWorkspace<WorkspaceOptionTicker>(baseUrl,
    option.active ? `/v1/workspace/options/${encodeURIComponent(option.id)}?network=${network}` : null, 20_000);
  const [scenario, setScenario] = useState(option.strike);
  const [quantity, setQuantity] = useState(option.minimumAmount ?? "1");
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 5_000);
    return () => window.clearInterval(timer);
  }, []);
  const strike = priceAtoms(option.strike);
  const outcome = priceAtoms(scenario);
  const premium = error || !book || now - book.observedAtMs > 45_000 ? null : priceAtoms(book.ask);
  const payout = strike !== null && outcome !== null ? (option.kind === "put" ? strike - outcome : outcome - strike) : null;
  const gross = payout === null ? null : payout > BigInt(0) ? payout : BigInt(0);
  const size = priceAtoms(quantity);
  const askSize = priceAtoms(book?.askSize);
  const minimum = priceAtoms(option.minimumAmount);
  const maximum = priceAtoms(option.maximumAmount);
  const increment = priceAtoms(option.sizeIncrement);
  let sizeError: string | null = null;
  if (size === null || size === BigInt(0)) sizeError = "Enter a positive size.";
  else if (minimum !== null && size < minimum) sizeError = `Minimum size ${option.minimumAmount}.`;
  else if (maximum !== null && size > maximum) sizeError = `Maximum size ${option.maximumAmount}.`;
  else if (increment !== null && increment > BigInt(0) && size % increment !== BigInt(0)) sizeError = `Use increments of ${option.sizeIncrement}.`;
  else if (premium === null || askSize === null) sizeError = "A current ask with size is required.";
  else if (size > askSize) sizeError = `Only ${book?.askSize} is visible at the best ask.`;
  const totalPremium = size !== null && sizeError === null && premium !== null ? size * premium : null;
  const totalPayout = gross !== null && size !== null && size > BigInt(0) ? size * gross : null;
  const breakEven = totalPremium === null || strike === null || premium === null ? null : option.kind === "put" ? strike - premium : strike + premium;
  const shown = (amount: bigint, decimals = 18) => `${formatUnits(amount, decimals)} ${option.quoteAsset}`;
  const stale = book !== null && now - book.observedAtMs > 45_000;
  const sized = (price: string | null | undefined, amount: string | null | undefined) => decimal(price) === null
    ? <Value>{null}</Value> : <>{decimal(price)}{amount ? <span className={styles.qty}> x {amount}</span> : null}</>;

  return <>
    <div className={styles.detailHead}>
      <div>
        <h3>{option.id}</h3>
        <p>{option.kind === "call" ? "Call" : "Put"} {strikeText(option.strike)} {option.quoteAsset}, {expiryLabel(option.expiresAtMs, true)}</p>
      </div>
      <Link href={`/events?symbol=${encodeURIComponent(option.underlying)}`}>Related events</Link>
    </div>
    <section className={styles.section} aria-label="Quote">
      <h4>Quote</h4>
      <dl>
        <Row label="Best bid">{sized(book?.bid, book?.bidSize)}</Row>
        <Row label="Best ask">{sized(book?.ask, book?.askSize)}</Row>
        <Row label="Mark"><Value>{decimal(book?.mark)}</Value></Row>
        <Row label="Index"><Value>{decimal(book?.index)}</Value></Row>
        <Row label="Expiry">{new Date(option.expiresAtMs).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" })} UTC</Row>
        <Row label="Minimum size"><Value>{option.minimumAmount}</Value></Row>
      </dl>
    </section>
    <section className={styles.section} aria-label="Greeks">
      <h4>Greeks</h4>
      <dl>
        <Row label="Delta"><Value>{decimal(book?.delta, 4)}</Value></Row>
        <Row label="Gamma"><Value>{decimal(book?.gamma, 6)}</Value></Row>
        <Row label="Vega"><Value>{decimal(book?.vega, 4)}</Value></Row>
        <Row label="Theta"><Value>{decimal(book?.theta, 4)}</Value></Row>
      </dl>
      <p className={styles.note}>
        {!option.active ? "Listed by the venue. Trading has not opened."
          : loading ? "Reading the current bid and ask."
          : error ? "The Derive ticker is unavailable or stale."
          : book ? `Derive ticker from ${new Date(book.observedAtMs).toLocaleTimeString()}${stale ? ", now stale" : ""}.` : "No ticker yet."}
      </p>
    </section>
    <section className={styles.section} aria-label="Payoff at expiry">
      <h4>Payoff at expiry</h4>
      <div className={styles.inputs}>
        <label><span>Underlying at expiry</span><input value={scenario} inputMode="decimal" maxLength={37} onChange={(event) => setScenario(event.target.value)} /></label>
        <label><span>Size</span><input value={quantity} inputMode="decimal" maxLength={37} onChange={(event) => setQuantity(event.target.value)} /></label>
      </div>
      <dl>
        <Row label={`Long ${option.kind} payoff`}><Value>{totalPayout === null ? null : shown(totalPayout, 36)}</Value></Row>
        <Row label="Premium at ask"><Value>{totalPremium === null ? null : shown(totalPremium, 36)}</Value></Row>
        <Row label="Break-even"><Value>{breakEven === null ? null : breakEven < BigInt(0) ? "None" : shown(breakEven)}</Value></Row>
        <Row label="PnL before fees"><Value>{totalPayout === null || totalPremium === null ? null : shown(totalPayout - totalPremium, 36)}</Value></Row>
      </dl>
      {sizeError ? <p className={styles.warn}>{sizeError}</p> : null}
      <p className={styles.note}>Uses the displayed best ask before fees. Orders and settlement are unavailable in this ticket.</p>
    </section>
  </>;
}

export function OptionMarketBoard({ baseUrl, initialCurrency = null }: { baseUrl: string | null; initialCurrency?: string | null }) {
  const start = initialCurrency && /^[A-Z0-9]{1,16}$/.test(initialCurrency) ? initialCurrency : "BTC";
  const [entry, setEntry] = useState(start);
  const [currency, setCurrency] = useState(start);
  const [side, setSide] = useState<Side>("all");
  const [network, setNetwork] = useState<Network>("reference");
  const [expiry, setExpiry] = useState<number | null>(null);
  const [instrument, select] = useState<string | null>(null);
  const [allStrikes, setAllStrikes] = useState(false);
  const [now] = useState(() => Date.now());
  const { data, loading, error } = useOptionCatalogue(baseUrl, currency, network);
  const underlyings = useMarketWorkspace<WorkspaceFeed<WorkspaceOptionUnderlying>>(baseUrl, "/v1/workspace/option-underlyings", 300_000).data;

  const quick = useMemo(() => {
    const listed = (underlyings?.entries ?? []).map((row) => row.currency);
    return [...PREFERRED.filter((symbol) => listed.includes(symbol)), ...listed.filter((symbol) => !PREFERRED.includes(symbol))].slice(0, 8);
  }, [underlyings]);
  const underlying = underlyings?.entries.find((row) => row.currency === currency) ?? null;
  const spot = underlying?.spotPrice ? Number(underlying.spotPrice) : null;
  const change = spot !== null && underlying?.spotPrice24h && Number(underlying.spotPrice24h) > 0 ? (spot / Number(underlying.spotPrice24h) - 1) * 100 : null;

  const expiries = useMemo(() => {
    const groups = new Map<number, ListedOption[]>();
    for (const row of data?.entries ?? []) groups.set(row.expiresAtMs, [...(groups.get(row.expiresAtMs) ?? []), row]);
    return [...groups.entries()].sort(([a], [b]) => a - b);
  }, [data]);
  const activeExpiry = expiries.find(([at]) => at === expiry)?.[0] ?? expiries[0]?.[0] ?? null;

  const strikes = useMemo(() => {
    const rows = new Map<string, Strike>();
    for (const option of expiries.find(([at]) => at === activeExpiry)?.[1] ?? []) {
      const row = rows.get(option.strike) ?? { strike: option.strike, value: Number(option.strike), call: null, put: null };
      rows.set(option.strike, { ...row, [option.kind]: option });
    }
    return [...rows.values()].filter((row) => side === "all" || row[side] !== null).sort((a, b) => a.value - b.value);
  }, [expiries, activeExpiry, side]);
  const above = spot === null ? -1 : strikes.findIndex((row) => row.value >= spot);
  const atm = spot === null ? Math.floor(strikes.length / 2) : above === -1 ? strikes.length : above;
  const from = allStrikes ? 0 : Math.max(0, atm - STRIKE_WINDOW);
  const visible = allStrikes ? strikes : strikes.slice(from, atm + STRIKE_WINDOW);
  const spotIndex = spot === null ? -1 : atm - from;

  const fallback = strikes[Math.min(atm, strikes.length - 1)];
  const option = strikes.flatMap((row) => [row.call, row.put]).find((row) => row !== null && row.id === instrument && (side === "all" || row.kind === side))
    ?? (fallback ? (side === "put" ? fallback.put : fallback.call) ?? fallback.put ?? fallback.call : null);
  const columns = side === "all" ? 9 : 10;
  const reset = () => { select(null); setExpiry(null); setAllStrikes(false); };
  const choose = (symbol: string) => { setEntry(symbol); setCurrency(symbol); reset(); };
  const partial = data !== null && data.loadedPages < Math.min(data.pages, MAX_PAGES);

  return <section className={styles.board} id="options" aria-labelledby="options-title">
    <header className={styles.head}>
      <div>
        <h2 id="options-title">{currency} options</h2>
        <p>{network === "testnet" ? "Derive Testnet" : "Derive mainnet reference"}, listed contracts by expiry and strike.</p>
      </div>
      <dl className={styles.stats}>
        <div><dt>Index</dt><dd><Value>{spot === null ? null : decimal(underlying?.spotPrice)}</Value></dd></div>
        <div><dt>24h</dt><dd className={change === null ? undefined : change >= 0 ? styles.up : styles.down}>
          <Value>{change === null ? null : `${change >= 0 ? "+" : ""}${change.toFixed(2)}%`}</Value></dd></div>
        <div><dt>Expiries</dt><dd><Value>{data ? String(expiries.length) : null}</Value></dd></div>
        <div><dt>Contracts</dt><dd><Value>{data ? data.entries.length.toLocaleString() : null}</Value></dd></div>
      </dl>
    </header>

    <div className={styles.toolbar}>
      {quick.length ? <div className={styles.segment} role="group" aria-label="Underlying">
        {quick.map((symbol) => <button key={symbol} type="button" aria-pressed={currency === symbol} onClick={() => choose(symbol)}>{symbol}</button>)}
      </div> : null}
      <form className={styles.search} onSubmit={(event) => {
        event.preventDefault();
        const value = entry.trim();
        if (/^[A-Z0-9]{1,16}$/.test(value)) { setCurrency(value); reset(); }
      }}>
        <label><span className={styles.srOnly}>Underlying</span>
          <input value={entry} placeholder="Underlying" maxLength={16} onChange={(event) => setEntry(event.target.value.toUpperCase())} /></label>
        <button type="submit">Search</button>
      </form>
      <div className={styles.spacer} />
      <div className={styles.segment} role="group" aria-label="Type">
        {SIDES.map(([id, label]) => <button key={id} type="button" aria-pressed={side === id} onClick={() => setSide(id)}>{label}</button>)}
      </div>
      <label className={styles.select}><span>Network</span><select value={network} onChange={(event) => {
        setNetwork(event.target.value === "testnet" ? "testnet" : "reference"); reset();
      }}><option value="reference">Mainnet reference</option><option value="testnet">Derive Testnet</option></select></label>
    </div>

    <div className={styles.grid}>
      <div className={styles.chain}>
        <div className={styles.expiries} role="tablist" aria-label="Expiry">
          {expiries.map(([at, rows]) => <button key={at} type="button" role="tab" aria-selected={at === activeExpiry}
            onClick={() => { setExpiry(at); select(null); setAllStrikes(false); }} title={`${rows.length} contracts`}>
            {expiryLabel(at, new Date(at).getUTCFullYear() !== new Date(now).getUTCFullYear())}<span>{daysLeft(at, now)}</span>
          </button>)}
          {!expiries.length ? <span className={styles.dim}>{loading ? "Loading expiries" : "No expiries"}</span> : null}
        </div>
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              {side === "all" ? <>
                <tr className={styles.groups}><th colSpan={4}>Calls</th><th className={styles.strike} /><th colSpan={4} className={styles.right}>Puts</th></tr>
                <tr><th className={styles.num}>Delta</th><th className={styles.num}>Mark</th><th className={styles.num}>Bid</th><th className={styles.num}>Ask</th>
                  <th className={`${styles.num} ${styles.strike}`}>Strike</th>
                  <th className={styles.num}>Bid</th><th className={styles.num}>Ask</th><th className={styles.num}>Mark</th><th className={styles.num}>Delta</th></tr>
              </> : <tr>
                <th className={`${styles.num} ${styles.strike}`}>Strike</th><th className={styles.num}>Bid size</th><th className={styles.num}>Bid</th>
                <th className={styles.num}>Ask</th><th className={styles.num}>Ask size</th><th className={styles.num}>Mark</th><th className={styles.num}>Delta</th>
                <th className={styles.num}>Gamma</th><th className={styles.num}>Vega</th><th className={styles.num}>Theta</th>
              </tr>}
            </thead>
            <tbody>
              {visible.flatMap((row, index) => [
                index === spotIndex ? <SpotRow key="spot" spot={spot} columns={columns} /> : null,
                <ChainRow key={`${activeExpiry}:${row.strike}`} row={row} side={side} spot={spot} selected={option?.id ?? null}
                  network={network} baseUrl={baseUrl} onSelect={select} />,
              ])}
              {visible.length && spotIndex === visible.length ? <SpotRow spot={spot} columns={columns} /> : null}
            </tbody>
          </table>
          {!visible.length ? <p className={styles.empty}>{loading ? "Reading listed options."
            : error && !data ? "The Derive option catalogue is unavailable or stale."
            : data ? `No ${side === "all" ? "" : `${side} `}contracts listed for ${currency}.` : "Choose an underlying."}</p> : null}
        </div>
        <div className={styles.chainFoot}>
          <span>
            {visible.length ? `${visible.length} of ${strikes.length} strikes. ` : ""}
            {partial ? "Some catalogue pages are unavailable. " : ""}
            {data && data.pages > MAX_PAGES ? `Showing the first ${(MAX_PAGES * 100).toLocaleString()} listings.` : ""}
          </span>
          {strikes.length > visible.length || allStrikes ? <button type="button" onClick={() => setAllStrikes(!allStrikes)}>
            {allStrikes ? "Strikes near the index" : `All ${strikes.length} strikes`}</button> : null}
        </div>
      </div>
      <aside className={styles.detail} aria-label="Selected contract">
        {option ? <OptionDetails key={`${network}:${option.id}`} baseUrl={baseUrl} option={option} network={network} />
          : <p className={styles.empty}>Select a contract in the chain to see its quote, greeks and payoff.</p>}
      </aside>
    </div>
  </section>;
}
