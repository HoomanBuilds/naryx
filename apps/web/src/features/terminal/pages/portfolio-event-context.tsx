"use client";

import { stressPortfolio, type WorkspaceEventList } from "@naryx/sdk";
import Link from "next/link";
import { useState } from "react";
import { useEvmWallet } from "@/features/wallet/evm-wallet";
import { useSolanaWallet } from "@/features/wallet/solana-wallet";
import { formatAtomicAmount } from "../format";
import { marketAssetLabel } from "../market-label";
import { useMarketWorkspace } from "./use-market-workspace";
import { usePortfolioIntelligence, type PortfolioIntelligenceRow } from "./use-portfolio-intelligence";
import styles from "./market-workspace.module.css";

function ExposureEvents({ ticker, baseUrl, count }: { ticker: string; baseUrl: string | null; count: number }) {
  const events = useMarketWorkspace<WorkspaceEventList>(baseUrl, `/v1/workspace/events?${new URLSearchParams({ query: ticker })}`, 90_000);
  const matches = (events.data?.predictions?.entries ?? []).filter((entry) => (
    entry.tags.some((tag) => tag.toUpperCase() === ticker) || entry.title.toUpperCase().split(/[^A-Z0-9.-]+/).includes(ticker)
  )).slice(0, 3);
  return <div className={styles.exposureRow}>
    <strong>{ticker}</strong><span>{count} observed position{count === 1 ? "" : "s"}</span>
    {matches.length ? <ul>{matches.map((item) => <li key={item.id}><Link href={`/events?symbol=${encodeURIComponent(ticker)}&event=${encodeURIComponent(item.id)}`}>{item.title}</Link></li>)}</ul>
      : <span>{events.loading ? "Reading related events" : "No exact ticker match in the current event results"}</span>}
    <Link href={`/events?symbol=${encodeURIComponent(ticker)}`}>See market events</Link>
  </div>;
}

export function PortfolioEvents({ rows, baseUrl }: { rows: readonly PortfolioIntelligenceRow[]; baseUrl: string | null }) {
  const observed = new Map<string, Set<string>>();
  for (const row of rows) {
    for (const position of row.positions) {
      const ticker = marketAssetLabel(position.underlyingId).toUpperCase();
      if (!/^[A-Z][A-Z0-9]{1,9}$/.test(ticker) || ticker === "USDC") continue;
      const snapshots = observed.get(ticker) ?? new Set();
      snapshots.add(position.snapshotId);
      observed.set(ticker, snapshots);
    }
  }
  if (observed.size === 0) return null;
  return <section className={styles.panel} aria-labelledby="portfolio-event-title">
    <div className={styles.panelHead}><h2 id="portfolio-event-title">Events for your positions</h2><span>Verified position snapshots</span></div>
    {[...observed].slice(0, 6).map(([ticker, snapshots]) => <ExposureEvents key={ticker} ticker={ticker} baseUrl={baseUrl} count={snapshots.size} />)}
  </section>;
}

export function PortfolioProtectionScenario({ baseUrl, onUseLoss }: { baseUrl: string | null; onUseLoss: (loss: string) => void }) {
  const solana = useSolanaWallet().selectedAccount?.address ?? null;
  const evm = useEvmWallet().account;
  const portfolio = usePortfolioIntelligence(baseUrl, [solana, evm]);
  const [selected, setSelected] = useState("");
  const [shock, setShock] = useState("-10");
  const choices = portfolio.rows.flatMap((row) => row.scenarioGroups.map((group) => ({
    id: `${row.strategyId}:${group.accountingAsset.assetId}`, group, label: group.underlyingIds.map(marketAssetLabel).join(", "),
  })));
  const group = choices.find((item) => item.id === selected)?.group ?? choices[0]?.group;
  const validShock = /^-?\d{1,3}$/.test(shock) && Number(shock) > -100 && Number(shock) <= 500;
  const result = validShock && group ? stressPortfolio(group.positions, {
    scenarioId: "event-protection-preview",
    priceShocksBps: group.underlyingIds.map((underlyingId) => ({ underlyingId, shockBps: BigInt(shock) * BigInt(100) })),
    closeCostMultiplierBps: BigInt(10_000),
    failedDependencyIds: [],
  }, group.accountingAsset) : null;
  const symbol = group ? marketAssetLabel(group.accountingAsset.assetId).toUpperCase() : null;
  let lossUsd: string | null = null;
  if (result && group && symbol === "USDC") {
    const atoms = result.lossQuoteAtoms > BigInt(0) ? result.lossQuoteAtoms : BigInt(0);
    const scale = BigInt(10) ** BigInt(group.accountingAsset.decimals);
    const cents = (atoms * BigInt(100) + scale - BigInt(1)) / scale;
    if (cents < BigInt(100_000_000_000)) lossUsd = `${cents / BigInt(100)}.${(cents % BigInt(100)).toString().padStart(2, "0")}`;
  }
  if (!solana && !evm) return <p className={styles.caption}>Connect a wallet to include observed package positions in the scenario.</p>;
  if (!group) return <p className={styles.caption}>{portfolio.loading ? "Reading portfolio exposures" : "No verified portfolio scenario is available. Enter a loss estimate above."}</p>;
  return <div className={styles.scenario}>
    <label className={styles.field}>Portfolio exposure <select value={selected || choices[0]?.id} onChange={(event) => setSelected(event.target.value)}>
      {choices.map((row) => <option key={row.id} value={row.id}>{row.label || "Portfolio group"}</option>)}
    </select></label>
    <label className={styles.field}>Price shock (%) <input value={shock} maxLength={4} inputMode="text" onChange={(event) => setShock(event.target.value)} aria-invalid={!validShock} /></label>
    {result ? <p>Modeled loss <strong>{formatAtomicAmount(result.lossQuoteAtoms, group.accountingAsset.decimals, symbol ?? "")}</strong></p> : null}
    {lossUsd !== null ? <button type="button" onClick={() => onUseLoss(lossUsd)}>Use this loss estimate</button> : null}
  </div>;
}
