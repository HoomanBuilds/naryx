"use client";

import type { WorkspaceFeed, WorkspaceOption, WorkspaceOptionTicker } from "@naryx/sdk";
import Link from "next/link";
import { useState } from "react";
import { formatUnits, parseUnits } from "viem";
import { useMarketWorkspace } from "./use-market-workspace";
import styles from "./market-workspace.module.css";

function priceAtoms(value: string | null | undefined) {
  return value && /^(?:0|[1-9]\d{0,17})(?:\.\d{1,18})?$/.test(value) ? parseUnits(value, 18) : null;
}

function OptionDetails({ baseUrl, option }: { baseUrl: string | null; option: WorkspaceOption }) {
  const { data: book, loading, error } = useMarketWorkspace<WorkspaceOptionTicker>(baseUrl, option.active ? `/v1/workspace/options/${encodeURIComponent(option.id)}` : null, 20_000);
  const [scenario, setScenario] = useState(option.strike);
  const strike = priceAtoms(option.strike);
  const outcome = priceAtoms(scenario);
  const premium = error ? null : priceAtoms(book?.ask);
  const payout = strike !== null && outcome !== null ? (option.kind === "put" ? strike - outcome : outcome - strike) : null;
  const gross = payout === null ? null : payout > BigInt(0) ? payout : BigInt(0);
  const net = gross === null || premium === null ? null : gross - premium;
  const shown = (amount: bigint) => `${formatUnits(amount, 18)} ${option.quoteAsset}`;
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
      <dl className={styles.stats}>
        <div><dt>Long {option.kind} payoff per unit</dt><dd>{gross === null ? "Enter an expiry price" : shown(gross)}</dd></div>
        <div><dt>PnL after observed premium</dt><dd>{net === null ? "Current ask and expiry price required" : shown(net)}</dd></div>
      </dl>
    </div>
    <p className={styles.caption}>Per-unit expiry scenario using the observed best ask before trading fees. Option execution requires a qualified testnet route.</p>
  </div>;
}

export function OptionMarketBoard({ baseUrl }: { baseUrl: string | null }) {
  const [entry, setEntry] = useState("BTC");
  const [currency, setCurrency] = useState("BTC");
  const [page, setPage] = useState(1);
  const [side, setSide] = useState("all");
  const [instrument, select] = useState<string | null>(null);
  const query = new URLSearchParams({ currency, page: String(page) });
  const { data, loading, error } = useMarketWorkspace<WorkspaceFeed<WorkspaceOption> & { pages: number }>(baseUrl, `/v1/workspace/options?${query}`, 90_000);
  const markets = (data?.entries ?? []).filter((row) => side === "all" || row.kind === side);
  const option = markets.find((row) => row.id === instrument) ?? markets[0];

  return <section className={styles.panel} id="options" aria-labelledby="options-title">
    <div className={styles.panelHead}><h2 id="options-title">Options</h2><span>Derive / Reference data</span></div>
    <form className={styles.predictControls} onSubmit={(event) => {
      event.preventDefault();
      if (/^[A-Z0-9]{0,16}$/.test(entry.trim())) { setCurrency(entry.trim()); setPage(1); select(null); }
    }}>
      <label className={styles.field}>Underlying <input value={entry} placeholder="Any underlying" maxLength={16} onChange={(event) => setEntry(event.target.value.toUpperCase())} /></label>
      <button type="submit">Search</button>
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
    {option ? <OptionDetails key={option.id} baseUrl={baseUrl} option={option} /> : null}
  </section>;
}
