"use client";

import type { WorkspaceFeed, WorkspaceOption, WorkspaceOptionTicker } from "@naryx/sdk";
import Link from "next/link";
import { useEffect, useState } from "react";
import { formatUnits, parseUnits } from "viem";
import { useMarketWorkspace } from "./use-market-workspace";
import styles from "./market-workspace.module.css";

type Network = "reference" | "testnet";
type ListedOption = WorkspaceOption & { sizeIncrement?: string | null; maximumAmount?: string | null };

function priceAtoms(value: string | null | undefined) {
  return value && /^(?:0|[1-9]\d{0,17})(?:\.\d{1,18})?$/.test(value) ? parseUnits(value, 18) : null;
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
  return <div className={styles.equityDetail}>
    <div className={styles.panelHead}><h3>{option.id}</h3><Link href={`/events?symbol=${encodeURIComponent(option.underlying)}`}>Related events</Link></div>
    <dl className={styles.stats}>
      <div><dt>Strike</dt><dd>{option.strike} {option.quoteAsset}</dd></div><div><dt>Expiry</dt><dd>{new Date(option.expiresAtMs).toLocaleString()}</dd></div>
      <div><dt>Best bid</dt><dd>{book?.bid ?? "Unavailable"}{book?.bidSize ? ` / Qty ${book.bidSize}` : ""}</dd></div>
      <div><dt>Best ask</dt><dd>{book?.ask ?? "Unavailable"}{book?.askSize ? ` / Qty ${book.askSize}` : ""}</dd></div>
      <div><dt>Mark</dt><dd>{book?.mark ?? "Unavailable"}</dd></div><div><dt>Index</dt><dd>{book?.index ?? "Unavailable"}</dd></div>
      <div><dt>Delta</dt><dd>{book?.delta ?? "Unavailable"}</dd></div><div><dt>Gamma</dt><dd>{book?.gamma ?? "Unavailable"}</dd></div>
      <div><dt>Vega</dt><dd>{book?.vega ?? "Unavailable"}</dd></div><div><dt>Theta</dt><dd>{book?.theta ?? "Unavailable"}</dd></div>
    </dl>
    {loading ? <p className={styles.caption}>Reading current bid and ask.</p> : null}
    {!option.active ? <p className={styles.caption}>The venue has listed this contract. Trading has not opened.</p> : null}
    {error ? <p className={styles.notice}>The Derive ticker is unavailable or stale.</p> : null}
    {book ? <p className={styles.caption}>Derive snapshot from {new Date(book.observedAtMs).toLocaleString()}. Minimum size {option.minimumAmount ?? "unpublished"}.</p> : null}
    <div className={styles.predictControls}>
      <label className={styles.field}>Underlying at expiry ({option.quoteAsset}) <input value={scenario} inputMode="decimal" maxLength={37} onChange={(event) => setScenario(event.target.value)} /></label>
      <label className={styles.field}>Position size <input value={quantity} inputMode="decimal" maxLength={37} onChange={(event) => setQuantity(event.target.value)} /></label>
      <dl className={styles.stats}>
        <div><dt>Long {option.kind} payoff at expiry</dt><dd>{totalPayout === null ? "Enter size and expiry price" : shown(totalPayout, 36)}</dd></div>
        <div><dt>Premium at observed ask</dt><dd>{totalPremium === null ? "Unavailable" : shown(totalPremium, 36)}</dd></div>
        <div><dt>Break-even price</dt><dd>{breakEven === null ? "Unavailable" : breakEven < BigInt(0) ? "No break-even" : shown(breakEven)}</dd></div>
        <div><dt>PnL at expiry before fees</dt><dd>{totalPayout === null || totalPremium === null ? "Unavailable" : shown(totalPayout - totalPremium, 36)}</dd></div>
      </dl>
    </div>
    {sizeError ? <p className={styles.notice}>{sizeError}</p> : null}
    <p className={styles.caption}>The estimate uses the displayed best ask before fees. Orders and settlement are unavailable in this ticket.</p>
  </div>;
}

export function OptionMarketBoard({ baseUrl, initialCurrency = null }: { baseUrl: string | null; initialCurrency?: string | null }) {
  const start = initialCurrency && /^[A-Z0-9]{1,16}$/.test(initialCurrency) ? initialCurrency : "BTC";
  const [entry, setEntry] = useState(start);
  const [currency, setCurrency] = useState(start);
  const [page, setPage] = useState(1);
  const [side, setSide] = useState("all");
  const [network, setNetwork] = useState<Network>("reference");
  const [instrument, select] = useState<string | null>(null);
  const query = new URLSearchParams({ currency, page: String(page), network });
  const { data, loading, error } = useMarketWorkspace<WorkspaceFeed<ListedOption> & { pages: number }>(baseUrl, `/v1/workspace/options?${query}`, 90_000);
  const markets = (data?.entries ?? []).filter((row) => side === "all" || row.kind === side);
  const option = markets.find((row) => row.id === instrument) ?? markets[0];

  return <section className={styles.panel} id="options" aria-labelledby="options-title">
    <div className={styles.panelHead}><h2 id="options-title">Options</h2><span>{network === "testnet" ? "Derive Testnet" : "Derive / Mainnet reference"}</span></div>
    <form className={styles.predictControls} onSubmit={(event) => {
      event.preventDefault();
      if (/^[A-Z0-9]{0,16}$/.test(entry.trim())) { setCurrency(entry.trim()); setPage(1); select(null); }
    }}>
      <label className={styles.field}>Underlying <input value={entry} placeholder="Any underlying" maxLength={16} onChange={(event) => setEntry(event.target.value.toUpperCase())} /></label>
      <button type="submit">Search</button>
      <label className={styles.field}>Network <select value={network} onChange={(event) => {
        setNetwork(event.target.value === "testnet" ? "testnet" : "reference"); setPage(1); select(null);
      }}><option value="reference">Mainnet reference</option><option value="testnet">Derive Testnet</option></select></label>
      <label className={styles.field}>Type <select value={side} onChange={(event) => setSide(event.target.value)}>
        <option value="all">Calls and puts</option><option value="call">Calls</option><option value="put">Puts</option>
      </select></label>
      {option ? <label className={styles.field}>Contract <select value={option.id} onChange={(event) => select(event.target.value)}>
        {markets.map((row) => <option key={row.id} value={row.id}>{row.id}</option>)}
      </select></label> : null}
    </form>
    {loading ? <p className={styles.notice}>Reading listed options.</p> : null}
    {error ? <p className={styles.notice}>The Derive option catalogue is unavailable or stale.</p> : null}
    {data && !option ? <p className={styles.notice}>No matching contracts on this page.</p> : null}
    {data && data.pages > 1 ? <div className={`${styles.actionRow} ${styles.predictControls}`}>
      <button type="button" disabled={page === 1 || loading} onClick={() => setPage(page - 1)}>Previous</button>
      <span>Page {page} of {data.pages}</span>
      <button type="button" disabled={loading || page >= data.pages} onClick={() => setPage(page + 1)}>Next</button>
    </div> : null}
    {option ? <OptionDetails key={`${network}:${option.id}`} baseUrl={baseUrl} option={option} network={network} /> : null}
  </section>;
}
