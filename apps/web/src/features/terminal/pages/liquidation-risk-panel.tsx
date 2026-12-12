"use client";

import {
  coverClearsLiquidation,
  coverLiquidationPrice,
  realizedVolatility,
  touchCoverPremium,
  touchProbability,
  type CoverPosition,
  type WorkspacePerp,
  type WorkspacePerpCandle,
} from "@naryx/sdk";
import { useMemo, useState } from "react";
import ticket from "./liquidation-risk-panel.module.css";

const HORIZONS = [["1h", 3_600], ["4h", 14_400], ["24h", 86_400], ["7d", 604_800]] as const;
const LEVERAGE = /^[1-9]\d{0,2}(?:\.\d{1,2})?$/;
const MARGIN = /^[1-9]\d{0,8}(?:\.\d{1,6})?$/;
const COVER_LOAD_BPS = 1_500;
const E8 = 100_000_000;

function toE8(value: number): bigint {
  return BigInt(Math.round(value * E8));
}

function fromE8(value: bigint): number {
  return Number(value) / E8;
}

/** The nearest level to liquidation that still provably covers it: every liquidating price touches it first. */
function coverLevel(position: CoverPosition, liquidation: bigint): bigint | null {
  const step = position.direction === "up" ? BigInt(1) : -BigInt(1);
  for (let offset = BigInt(0); offset < BigInt(64); offset += BigInt(1)) {
    const level = liquidation + step * offset;
    if (coverClearsLiquidation(position, level)) return level;
  }
  return null;
}

export function LiquidationRiskPanel({ market, mark, candles }: {
  market: WorkspacePerp; mark: number | null; candles: readonly WorkspacePerpCandle[] | null;
}) {
  const maxLeverage = market.maxLeverage ?? 10;
  const [side, setSide] = useState<"up" | "down">("up");
  const [leverage, setLeverage] = useState(String(Math.min(5, maxLeverage)));
  const [margin, setMargin] = useState("100");
  const [horizon, setHorizon] = useState<number>(86_400);

  const volatility = useMemo(() => {
    const closes = (candles ?? []).map((bar) => Number(bar.close));
    return realizedVolatility(closes, 3_600);
  }, [candles]);

  const leverageValue = LEVERAGE.test(leverage) ? Number(leverage) : null;
  const marginValue = MARGIN.test(margin) ? Number(margin) : null;
  const ratio = market.maintenanceRatioBps ?? 5_000;
  const valid = mark !== null && mark > 0 && leverageValue !== null && leverageValue >= 1 && leverageValue <= maxLeverage && marginValue !== null;

  const result = useMemo(() => {
    if (!valid || mark === null || leverageValue === null || marginValue === null) return null;
    const marginAtoms = BigInt(Math.round(marginValue * 1e6));
    const position: CoverPosition = {
      direction: side, marginAtoms, notionalAtoms: marginAtoms * BigInt(Math.round(leverageValue * 100)) / BigInt(100),
      entryPriceE8: toE8(mark), maintenanceBps: BigInt(Math.max(1, Math.floor(ratio / maxLeverage))),
    };
    const liquidation = coverLiquidationPrice(position);
    if (liquidation === null || liquidation <= BigInt(0)) return { position, liquidation: null, level: null, probability: null, premium: null };
    const level = coverLevel(position, liquidation);
    const probability = level === null || volatility === null ? null
      : touchProbability({ spot: mark, level: fromE8(level), volatility, horizonSeconds: horizon });
    const premium = probability === null ? null : touchCoverPremium(probability, marginAtoms, COVER_LOAD_BPS);
    return { position, liquidation, level, probability, premium };
  }, [valid, mark, leverageValue, marginValue, side, ratio, maxLeverage, volatility, horizon]);

  const distance = result?.liquidation && mark ? (fromE8(result.liquidation) - mark) / mark * 100 : null;

  const row = (label: string, value: string, tone?: string) => <div><dt>{label}</dt><dd className={tone}>{value}</dd></div>;
  return <section className={ticket.ticket} aria-labelledby="liquidation-risk-title">
    <div className={ticket.head}><h2 id="liquidation-risk-title">Liquidation and refund cover</h2><span>Estimate</span></div>
    <div className={ticket.body}>
      <div className={ticket.sides} role="group" aria-label="Side">
        <button type="button" aria-pressed={side === "up"} className={ticket.long} onClick={() => setSide("up")}>Long</button>
        <button type="button" aria-pressed={side === "down"} className={ticket.short} onClick={() => setSide("down")}>Short</button>
      </div>
      <label className={ticket.field}><span>Margin</span><div><input value={margin} inputMode="decimal" maxLength={16} onChange={(event) => setMargin(event.target.value)} /><em>USD</em></div></label>
      <label className={ticket.field}><span>Leverage <small>up to {maxLeverage}x</small></span><div><input value={leverage} inputMode="decimal" maxLength={6} onChange={(event) => setLeverage(event.target.value)} /><em>x</em></div></label>
      <div className={ticket.chips} role="group" aria-label="Leverage presets">
        {[2, 5, 10, 20].filter((value) => value <= maxLeverage).map((value) => <button key={value} type="button" aria-pressed={leverage === String(value)} onClick={() => setLeverage(String(value))}>{value}x</button>)}
      </div>
      <div className={ticket.field}><span>Cover window</span></div>
      <div className={ticket.chips} role="group" aria-label="Horizon">
        {HORIZONS.map(([label, seconds]) => <button key={label} type="button" aria-pressed={horizon === seconds} onClick={() => setHorizon(seconds)}>{label}</button>)}
      </div>
      {!valid ? <p className={ticket.note}>{mark === null ? "Waiting for a live mark price." : `Enter leverage between 1x and ${maxLeverage}x and a positive margin.`}</p> : null}
      {result ? <dl className={ticket.summary}>
        {row("Entry (mark)", mark?.toLocaleString(undefined, { maximumFractionDigits: 6 }) ?? "-")}
        {row("Position size", leverageValue && marginValue ? `$${(leverageValue * marginValue).toLocaleString(undefined, { maximumFractionDigits: 2 })}` : "-")}
        {row("Liquidation price", result.liquidation === null ? "None" : fromE8(result.liquidation).toLocaleString(undefined, { maximumFractionDigits: 6 }))}
        {row("Distance", distance === null ? "-" : `${distance > 0 ? "+" : ""}${distance.toFixed(2)}%`)}
        {row("Volatility", volatility === null ? "Not enough data" : `${(volatility * 100).toFixed(1)}% a year`)}
        {row(`Chance of liquidation, ${HORIZONS.find(([, seconds]) => seconds === horizon)?.[0]}`, result.probability === null ? "-" : `${(result.probability * 100).toFixed(2)}%`,
          result.probability !== null && result.probability > 0.2 ? ticket.down : undefined)}
        {row("Refund cover premium", result.premium === null ? "-" : `$${(Number(result.premium) / 1e6).toFixed(2)}`)}
        {row("Cover level", result.level === null ? "-" : fromE8(result.level).toLocaleString(undefined, { maximumFractionDigits: 6 }))}
        {row("Lose if liquidated, with cover", result.premium === null ? "-" : `$${(Number(result.premium) / 1e6).toFixed(2)}`)}
        {row("Lose if liquidated, without", marginValue === null ? "-" : `$${marginValue.toFixed(2)}`, ticket.down)}
      </dl> : null}
      <p className={ticket.note}>Touch probability over the window from last week&apos;s hourly volatility. The cover pays your margin back if the
        level is touched, and any liquidating price must touch it first. Estimate only, not an offer.</p>
    </div>
  </section>;
}
