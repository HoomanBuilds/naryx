"use client";

import type { WorkspaceEquity, WorkspaceEquityQuote, WorkspaceFeed } from "@naryx/sdk";
import Link from "next/link";
import { useState } from "react";
import { formatUnits } from "viem";
import { useMarketWorkspace } from "./use-market-workspace";
import styles from "./market-workspace.module.css";

const PAGE_SIZE = 24;

function EquityQuote({ asset, baseUrl }: { asset: WorkspaceEquity; baseUrl: string | null }) {
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [size, setSize] = useState("25");
  const [request, setRequest] = useState<string | null>(null);
  const quote = useMarketWorkspace<WorkspaceEquityQuote>(baseUrl, request, 20_000);
  const supported = !asset.issuerHalted && asset.deployments.some((deployment) => deployment.network.toLowerCase() === "solana");
  const valid = /^(?:0|[1-9]\d{0,7})(?:\.\d{1,18})?$/.test(size) && Number(size) > 0;

  return <div className={styles.equityDetail}>
    <div className={styles.panelHead}><h2>{asset.symbol} / {asset.name}</h2><Link href={`/events?symbol=${encodeURIComponent(asset.underlyingSymbol)}`}>Related events</Link></div>
    <form className={styles.predictControls} onSubmit={(e) => {
      e.preventDefault();
      if (valid && supported) setRequest(`/v1/workspace/equities/${encodeURIComponent(asset.symbol)}/quote?${new URLSearchParams({ side, size })}`);
    }}>
      <label className={styles.field}>Side <select value={side} onChange={(e) => { setSide(e.target.value === "sell" ? "sell" : "buy"); setRequest(null); }}>
        <option value="buy">Buy</option><option value="sell">Sell</option>
      </select></label>
      <label className={styles.field}>{side === "buy" ? "USDC to spend" : `Raw ${asset.symbol} tokens to sell`} <input value={size} inputMode="decimal" maxLength={27} onChange={(e) => { setSize(e.target.value); setRequest(null); }} /></label>
      <button type="submit" disabled={!valid || !supported || quote.loading}>Get reference quote</button>
    </form>
    {!supported ? <p className={styles.notice}>The issuer has no available Solana listing for this instrument.</p> : null}
    {quote.error ? <p className={styles.notice}>A current route is unavailable for this size.</p> : null}
    {quote.data ? <dl className={styles.stats}>
      <div><dt>Input</dt><dd>{formatUnits(BigInt(quote.data.inputAtoms), side === "buy" ? 6 : quote.data.assetDecimals)} {side === "buy" ? "USDC" : asset.symbol}</dd></div>
      <div><dt>Reference output</dt><dd>{formatUnits(BigInt(quote.data.outputAtoms), side === "buy" ? quote.data.assetDecimals : 6)} {side === "buy" ? asset.symbol : "USDC"}</dd></div>
      <div><dt>Router</dt><dd>{quote.data.router ?? "Jupiter"}</dd></div>
      <div><dt>Observed</dt><dd>{new Date(quote.data.observedAtMs).toLocaleTimeString()}</dd></div>
    </dl> : null}
    <p className={styles.caption}>Read-only venue pricing. Token quantities are shown before the issuer&apos;s corporate-action multiplier.</p>
  </div>;
}

export function EquityCatalogue({ baseUrl }: { baseUrl: string | null }) {
  const { data, loading, error } = useMarketWorkspace<WorkspaceFeed<WorkspaceEquity>>(baseUrl, "/v1/workspace/equities", 90_000);
  const [input, setInput] = useState("");
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [selected, setSelected] = useState<string | null>(null);
  const term = input.trim().toLowerCase();
  const assets = (data?.entries ?? []).filter((asset) => (
    [asset.symbol, asset.name, asset.underlyingSymbol].some((field) => field.toLowerCase().includes(term))
  ));
  const detail = assets.find((asset) => asset.symbol === selected);

  return <section className={styles.panel} aria-labelledby="equities-title">
    <div className={styles.panelHead}><h2 id="equities-title">Tokenized stocks and ETFs</h2><span>xStocks / Market discovery</span></div>
    <div className={styles.catalogueTools}>
      <label className={styles.field}>Search equities <input value={input} maxLength={100} onChange={(e) => { setInput(e.target.value); setLimit(PAGE_SIZE); }} placeholder="Company or ticker" /></label>
    </div>
    {loading ? <p className={styles.notice} role="status">Loading the xStocks catalogue</p> : null}
    {error ? <p className={styles.notice} role="status">{error}{data ? ". Showing the last available catalogue." : ""}</p> : null}
    {!loading && !error && assets.length === 0 ? <p className={styles.notice}>No matching xStocks instruments.</p> : null}
    {data ? <p className={styles.caption}>{assets.length.toLocaleString()} instruments / Observed {new Date(data.observedAtMs).toLocaleString()}</p> : null}
    {detail ? <EquityQuote key={detail.symbol} asset={detail} baseUrl={baseUrl} /> : null}
    <div className={styles.catalogueRows}>{assets.slice(0, limit).map((asset) => (
      <button type="button" key={asset.symbol} aria-pressed={asset.symbol === selected} onClick={() => setSelected(asset.symbol)}>
        <strong>{asset.symbol} <small>{asset.name}</small></strong>
        <small>{asset.issuerHalted ? "Issuer halted" : asset.issuerSession ?? "Issuer session unavailable"}</small>
        <small>{asset.deployments.map((deployment) => deployment.network).join(", ") || "Network unavailable"}</small>
      </button>
    ))}</div>
    {assets.length > limit ? <div className={`${styles.actionRow} ${styles.catalogueTools}`}><button type="button" onClick={() => setLimit((previous) => previous + PAGE_SIZE)}>Show more</button></div> : null}
  </section>;
}
