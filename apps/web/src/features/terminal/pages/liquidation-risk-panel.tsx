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
import styles from "./market-workspace.module.css";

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

  return <section className={styles.panel} aria-labelledby="liquidation-risk-title">
    <div className={styles.panelHead}><h2 id="liquidation-risk-title">Liquidation risk and refund cover</h2><span>{market.symbol} / Model estimate</span></div>
    <div className={styles.catalogueTools}>
      <div className={styles.segments} role="group" aria-label="Side">
        <button type="button" aria-pressed={side === "up"} onClick={() => setSide("up")}>Long</button>
        <button type="button" aria-pressed={side === "down"} onClick={() => setSide("down")}>Short</button>
      </div>
      <label className={styles.field}>Leverage (1x to {maxLeverage}x) <input value={leverage} inputMode="decimal" maxLength={6} onChange={(event) => setLeverage(event.target.value)} /></label>
      <label className={styles.field}>Margin (USD) <input value={margin} inputMode="decimal" maxLength={16} onChange={(event) => setMargin(event.target.value)} /></label>
      <div className={styles.segments} role="group" aria-label="Horizon">
        {HORIZONS.map(([label, seconds]) => <button key={label} type="button" aria-pressed={horizon === seconds} onClick={() => setHorizon(seconds)}>{label}</button>)}
      </div>
    </div>
    {!valid ? <p className={styles.notice}>{mark === null ? "Waiting for a live mark price." : `Enter leverage between 1x and ${maxLeverage}x and a positive margin.`}</p> : null}
    {result ? <dl className={styles.stats}>
      <div><dt>Entry (mark)</dt><dd>{mark?.toLocaleString(undefined, { maximumFractionDigits: 6 })}</dd></div>
      <div><dt>Liquidation price</dt><dd>{result.liquidation === null ? "None" : fromE8(result.liquidation).toLocaleString(undefined, { maximumFractionDigits: 6 })}</dd></div>
      <div><dt>Distance</dt><dd>{distance === null ? "-" : `${distance > 0 ? "+" : ""}${distance.toFixed(2)}%`}</dd></div>
      <div><dt>Realized volatility</dt><dd>{volatility === null ? "Not enough candles" : `${(volatility * 100).toFixed(1)}% a year`}</dd></div>
      <div><dt>Chance of liquidation ({HORIZONS.find(([, seconds]) => seconds === horizon)?.[0]})</dt>
        <dd className={result.probability !== null && result.probability > 0.2 ? styles.down : undefined}>{result.probability === null ? "-" : `${(result.probability * 100).toFixed(2)}%`}</dd></div>
      <div><dt>Refund cover premium</dt><dd>{result.premium === null ? "-" : `$${(Number(result.premium) / 1e6).toFixed(2)}`}</dd></div>
      <div><dt>Worst case with cover</dt><dd>{result.premium === null ? "-" : `-$${(Number(result.premium) / 1e6).toFixed(2)} if liquidated`}</dd></div>
      <div><dt>Cover level</dt><dd>{result.level === null ? "-" : `${fromE8(result.level).toLocaleString(undefined, { maximumFractionDigits: 6 })} (proven)`}</dd></div>
    </dl> : null}
    <p className={styles.caption}>Liquidation uses the venue maintenance ratio at max leverage applied to entry notional. The chance of liquidation is the
      probability that price touches the cover level within the horizon under a driftless lognormal model with volatility from the last week of
      hourly closes; closed-session hours lower the estimate for stocks. The refund cover pays back the margin if the level is touched, and the cover
      level is checked so that any liquidating price must touch it first. Estimates only, not an offer.</p>
  </section>;
}
