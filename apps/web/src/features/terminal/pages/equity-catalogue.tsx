"use client";

import type { WorkspaceEquity, WorkspaceFeed } from "@naryx/sdk";
import Link from "next/link";
import { useState } from "react";
import { useMarketWorkspace } from "./use-market-workspace";
import styles from "./market-workspace.module.css";

const PAGE_SIZE = 24;

export function EquityCatalogue({ baseUrl }: { baseUrl: string | null }) {
  const { data, loading, error } = useMarketWorkspace<WorkspaceFeed<WorkspaceEquity>>(baseUrl, "/v1/workspace/equities", 90_000);
  const [input, setInput] = useState("");
  const [limit, setLimit] = useState(PAGE_SIZE);
  const term = input.trim().toLowerCase();
  const assets = (data?.entries ?? []).filter((asset) => (
    [asset.symbol, asset.name, asset.underlyingSymbol].some((field) => field.toLowerCase().includes(term))
  ));

  return <section className={styles.panel} aria-labelledby="equities-title">
    <div className={styles.panelHead}><h2 id="equities-title">Tokenized stocks and ETFs</h2><span>xStocks / Market discovery</span></div>
    <div className={styles.catalogueTools}>
      <label className={styles.field}>Search equities <input value={input} maxLength={100} onChange={(e) => { setInput(e.target.value); setLimit(PAGE_SIZE); }} placeholder="Company or ticker" /></label>
    </div>
    {loading ? <p className={styles.notice} role="status">Loading the xStocks catalogue</p> : null}
    {error ? <p className={styles.notice} role="status">{error}{data ? ". Showing the last available catalogue." : ""}</p> : null}
    {!loading && !error && assets.length === 0 ? <p className={styles.notice}>No matching xStocks instruments.</p> : null}
    {data ? <p className={styles.caption}>{assets.length.toLocaleString()} instruments / Observed {new Date(data.observedAtMs).toLocaleString()}</p> : null}
    <div className={styles.catalogueRows}>{assets.slice(0, limit).map((asset) => (
      <Link key={asset.symbol} href={`/events?symbol=${encodeURIComponent(asset.underlyingSymbol)}`}>
        <strong>{asset.symbol} <small>{asset.name}</small></strong>
        <small>{asset.issuerHalted ? "Issuer halted" : asset.issuerSession ?? "Issuer session unavailable"}</small>
        <small>{asset.deployments.map((deployment) => deployment.network).join(", ") || "Network unavailable"}</small>
        <small>View related events</small>
      </Link>
    ))}</div>
    {assets.length > limit ? <div className={`${styles.actionRow} ${styles.catalogueTools}`}><button type="button" onClick={() => setLimit((previous) => previous + PAGE_SIZE)}>Show more</button></div> : null}
  </section>;
}
