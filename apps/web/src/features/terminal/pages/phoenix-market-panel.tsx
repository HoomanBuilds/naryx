"use client";

import { useState } from "react";
import type { WorkspacePerpContext } from "@naryx/sdk";
import { useMarketWorkspace } from "./use-market-workspace";
import styles from "./perp-explorer.module.css";

export const PHOENIX_PUBLIC_API = "https://perp-api.phoenix.trade";

const priceFormat = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 6 });
const quantityFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 6 });
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });

function depth(levels: readonly (readonly [string, string])[]) {
  let total = 0;
  return levels.map(([price, size]) => {
    total += Number(size);
    return { price: Number(price), size: Number(size), total };
  });
}

function PhoenixBook({ book, symbol }: { book: WorkspacePerpContext["book"]; symbol: string }) {
  const [side, setSide] = useState<"Both" | "Bids" | "Asks">("Both");
  if (!book) return <p className={styles.empty} role="status">Phoenix order book unavailable.</p>;
  const asks = depth(book.asks);
  const bids = depth(book.bids);
  const bestAsk = asks[0]?.price;
  const bestBid = bids[0]?.price;
  const spread = bestAsk === undefined || bestBid === undefined ? null : bestAsk - bestBid;
  const cap = Math.max(asks.at(-1)?.total ?? 0, bids.at(-1)?.total ?? 0, 1e-12);
  const rows = (levels: ReturnType<typeof depth>, kind: "ask" | "bid") => levels.map(({ price, size, total }, index) =>
    <tr key={`${price}:${index}`} style={{ backgroundSize: `${total / cap * 100}% 100%` }} className={kind === "ask" ? styles.askRow : styles.bidRow}>
      <td>{priceFormat.format(price)}</td><td>{quantityFormat.format(size)}</td><td>{quantityFormat.format(total)}</td>
    </tr>);
  return <>
    <div className={styles.bookControls}>
      <div className={styles.panelButtons} role="group" aria-label="Book sides">
        {(["Both", "Bids", "Asks"] as const).map((value) =>
          <button key={value} type="button" aria-pressed={value === side} onClick={() => setSide(value)}>{value}</button>)}
      </div>
      <time dateTime={new Date(book.observedAtMs).toISOString()} title="Last book snapshot">{timeFormat.format(book.observedAtMs)}</time>
    </div>
    <div className={styles.bookScroll}>
      <table className={styles.book}>
        <thead><tr><th scope="col">Price</th><th scope="col">Size ({symbol})</th><th scope="col">Total ({symbol})</th></tr></thead>
        {side !== "Bids" ? <tbody>{asks.length ? rows([...asks].reverse(), "ask") : <tr><td colSpan={3}>No asks</td></tr>}</tbody> : null}
        <tbody><tr className={styles.spreadRow}><td>Spread</td><td>{spread === null ? "-" : priceFormat.format(spread)}</td>
          <td>{spread === null || !bestAsk ? "-" : `${(spread / bestAsk * 10_000).toFixed(1)} bps`}</td></tr></tbody>
        {side !== "Asks" ? <tbody>{bids.length ? rows(bids, "bid") : <tr><td colSpan={3}>No bids</td></tr>}</tbody> : null}
      </table>
    </div>
  </>;
}

type PhoenixFill = {
  marketSymbol: string;
  baseQty: string;
  price: string;
  timestamp: string;
  transactionSignature: string;
};

function PhoenixTrades({ symbol }: { symbol: string }) {
  const source = useMarketWorkspace<{ data?: PhoenixFill[] }>(PHOENIX_PUBLIC_API, `/v1/trades/${encodeURIComponent(symbol)}/fills?limit=50`, 15_000);
  const rows = Array.isArray(source.data?.data) ? source.data.data.slice(0, 50).flatMap((trade, index) => {
    if (trade?.marketSymbol !== symbol || !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(trade.transactionSignature)) return [];
    const size = Math.abs(Number(trade.baseQty)), price = Number(trade.price), time = Date.parse(trade.timestamp);
    return Number.isFinite(size) && size > 0 && Number.isFinite(price) && price > 0 && Number.isFinite(time)
      ? [{ price, size, time, key: `${trade.transactionSignature}:${index}` }] : [];
  }) : [];
  return <>
    {source.error ? <p className={styles.empty} role="status">{rows.length ? "Showing the last available fills." : "Phoenix trades unavailable."}</p> : null}
    <div className={styles.bookScroll}>
      <table className={styles.book}>
        <thead><tr><th scope="col">Price</th><th scope="col">Size ({symbol})</th><th scope="col">Time</th></tr></thead>
        <tbody>{rows.length ? rows.map((row) => <tr key={row.key}><td>{priceFormat.format(row.price)}</td>
          <td>{quantityFormat.format(row.size)}</td><td><time dateTime={new Date(row.time).toISOString()}>{timeFormat.format(row.time)}</time></td></tr>)
          : <tr><td colSpan={3}>{source.loading ? "Loading trades" : source.error ? "-" : "No recent fills"}</td></tr>}</tbody>
      </table>
    </div>
  </>;
}

export function PhoenixMarketPanel({ book, symbol, reference = false }: { book: WorkspacePerpContext["book"]; symbol: string; reference?: boolean }) {
  const [view, setView] = useState<"Order book" | "Trades">("Order book");
  return <aside className={styles.marketPanel} aria-label={`${symbol} Phoenix market activity`}>
    <header className={styles.panelHead}>
      <div className={styles.panelButtons} role="group" aria-label="Market activity view">
        {(["Order book", "Trades"] as const).map((value) =>
          <button key={value} type="button" aria-pressed={view === value} onClick={() => setView(value)}>{value}</button>)}
      </div>
      <span>{reference ? "Phoenix reference" : "Phoenix"}</span>
    </header>
    {view === "Order book" ? <PhoenixBook book={book} symbol={symbol} /> : <PhoenixTrades symbol={symbol} />}
  </aside>;
}
