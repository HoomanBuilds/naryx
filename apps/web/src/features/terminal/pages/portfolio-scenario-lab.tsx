"use client";

import { useEffect, useState } from "react";
import { NaryxApiError, NaryxClient, coverClearsLiquidation, coverLiquidationPrice, isCoverLiquidatable,
  stressPortfolio, type CoverPosition, type NormalizedPosition, type WorkspaceFeed,
  type WorkspaceOption, type WorkspaceOptionTicker } from "@naryx/sdk";
import { formatUnits, parseUnits } from "viem";
import { formatAtomicAmount } from "../format";
import { marketAssetLabel } from "../market-label";
import type { PortfolioIntelligenceRow, PortfolioScenarioGroup } from "./use-portfolio-intelligence";
import { useMarketWorkspace } from "./use-market-workspace";
import styles from "./pages.module.css";

const SIGNED_PERCENT = /^-?(?:0|[1-9][0-9]{0,2})$/;
const POSITIVE_PERCENT = /^(?:100|[1-9][0-9]{2}|1000)$/;
const WHOLE_PERCENT = /^(?:0|[1-9][0-9]?|100)$/;
const CERTAIN_EVIDENCE_MS = BigInt(300_000);

type DeRiskStep = Readonly<{ key: string; title: string; detail: string }>;

function deRiskSteps(actions: readonly unknown[], positions: readonly NormalizedPosition[]): readonly DeRiskStep[] {
  return actions.map((raw, index) => {
    const action = raw as Record<string, unknown> | null;
    const key = `${index}`;
    if (action?.kind === "ENTER_REDUCE_ONLY") return { key, title: "Enter reduce-only", detail: "No risk-increasing order is admitted afterward." };
    if (action?.kind === "LOCK_FOR_MANUAL_RECOVERY" && typeof action.reason === "string") {
      return { key, title: "Lock for manual recovery", detail: action.reason };
    }
    if (action?.kind === "CANCEL_RISK_INCREASING_ORDER" && typeof action.orderId === "string") {
      return { key, title: "Cancel risk-increasing order", detail: action.orderId };
    }
    if (action?.kind === "REDUCE_LEGS" && (action.mode === "ATOMIC_PAIRED" || action.mode === "BOUNDED_PAIRED_UNWIND") && Array.isArray(action.reductions)) {
      const legs = action.reductions.map((entry) => {
        const reduction = entry as Record<string, unknown> | null;
        const position = positions.find((candidate) => candidate.snapshotId === reduction?.snapshotId);
        if (position === undefined || typeof reduction?.reduceBaseAtoms !== "bigint") throw new Error("The de-risk plan names a leg this view does not hold.");
        const base = position.markPrice.baseAsset;
        return `${position.venueId} ${position.marketId} ${formatAtomicAmount(reduction.reduceBaseAtoms, base.decimals, base.assetId.toUpperCase())}`;
      });
      return { key, title: action.mode === "ATOMIC_PAIRED" ? "Reduce legs together (atomic group)" : "Reduce legs in a bounded paired unwind", detail: legs.join("; ") };
    }
    throw new Error("The de-risk plan contains an action this terminal does not recognize, so it is not shown.");
  });
}

function short(value: string): string {
  return value.length > 24 ? `${value.slice(0, 14)}...${value.slice(-7)}` : value;
}

type ListedProtectionOption = WorkspaceOption & { sizeIncrement?: string | null; maximumAmount?: string | null };

function protectionPriceAtoms(value: string | null | undefined): bigint | null {
  return value && /^(?:0|[1-9]\d{0,17})(?:\.\d{1,18})?$/.test(value) ? parseUnits(value, 18) : null;
}

function markPriceAtoms18(position: NormalizedPosition): bigint | null {
  const { quoteAtoms, baseAtoms, baseAsset, quoteAsset } = position.markPrice;
  if (baseAtoms <= BigInt(0) || quoteAtoms < BigInt(0)) return null;
  const exponent = 18 + baseAsset.decimals - quoteAsset.decimals;
  return exponent >= 0
    ? (quoteAtoms * BigInt(10) ** BigInt(exponent)) / baseAtoms
    : quoteAtoms / (baseAtoms * BigInt(10) ** BigInt(-exponent));
}

function atoms36ToQuoteAtoms(value36: bigint, decimals: number, roundUp: boolean): bigint {
  const shift = 36 - decimals;
  if (shift >= 0) {
    const divisor = BigInt(10) ** BigInt(shift);
    return roundUp ? (value36 + divisor - BigInt(1)) / divisor : value36 / divisor;
  }
  return value36 * BigInt(10) ** BigInt(-shift);
}

function ProtectionPlanner({ baseUrl, group, result, scenario, reductionPercent }: {
  baseUrl: string;
  group: PortfolioScenarioGroup;
  result: ReturnType<typeof stressPortfolio>;
  scenario: Parameters<typeof stressPortfolio>[1];
  reductionPercent: string;
}) {
  const [underlyingId, setUnderlyingId] = useState("");
  const [putId, setPutId] = useState("");
  const [putSize, setPutSize] = useState("1");
  const effectiveUnderlyingId = group.underlyingIds.includes(underlyingId) ? underlyingId : group.underlyingIds[0] ?? "";
  const ticker = marketAssetLabel(effectiveUnderlyingId || null).toUpperCase();
  const underlyingPositions = group.positions.filter((position) => position.underlyingId === effectiveUnderlyingId);
  const netQuantity = underlyingPositions.reduce((sum, position) => sum + position.quantityBaseAtoms, BigInt(0));
  const representative = underlyingPositions.find((position) => position.quantityBaseAtoms > BigInt(0)) ?? underlyingPositions[0] ?? null;
  const markAtoms = representative ? markPriceAtoms18(representative) : null;
  const shockBps = scenario.priceShocksBps.find((shock) => shock.underlyingId === effectiveUnderlyingId)?.shockBps ?? BigInt(0);
  const scenarioAtoms = markAtoms !== null && shockBps > BigInt(-10_000)
    ? (markAtoms * (BigInt(10_000) + shockBps)) / BigInt(10_000) : null;
  const validTicker = /^[A-Z0-9]{1,16}$/.test(ticker);
  const options = useMarketWorkspace<WorkspaceFeed<ListedProtectionOption>>(baseUrl,
    validTicker && netQuantity > BigInt(0)
      ? `/v1/workspace/options?${new URLSearchParams({ currency: ticker, page: "1", network: "testnet" })}` : null, 90_000);
  const puts = (options.data?.entries ?? [])
    .filter((option) => option.kind === "put" && option.active && protectionPriceAtoms(option.strike) !== null)
    .sort((left, right) => {
      const leftDistance = protectionPriceAtoms(left.strike)! - (markAtoms ?? BigInt(0));
      const rightDistance = protectionPriceAtoms(right.strike)! - (markAtoms ?? BigInt(0));
      const byDistance = (leftDistance < BigInt(0) ? -leftDistance : leftDistance)
        - (rightDistance < BigInt(0) ? -rightDistance : rightDistance);
      return byDistance < BigInt(0) ? -1 : byDistance > BigInt(0) ? 1
        : left.expiresAtMs - right.expiresAtMs || left.id.localeCompare(right.id);
    });
  const chosenPut = puts.find((option) => option.id === putId) ?? puts[0] ?? null;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const interval = window.setInterval(() => setNow(Date.now()), 5_000); return () => window.clearInterval(interval); }, []);
  const tickerFeed = useMarketWorkspace<WorkspaceOptionTicker>(baseUrl,
    chosenPut ? `/v1/workspace/options/${encodeURIComponent(chosenPut.id)}?network=testnet` : null, 20_000);
  const premium = !tickerFeed.error && tickerFeed.data && now - tickerFeed.data.observedAtMs <= 45_000
    ? protectionPriceAtoms(tickerFeed.data.ask) : null;
  const askSize = tickerFeed.data ? protectionPriceAtoms(tickerFeed.data.askSize) : null;
  const sizeAtoms = protectionPriceAtoms(putSize);
  const minimumAtoms = chosenPut ? protectionPriceAtoms(chosenPut.minimumAmount) : null;
  const maximumAtoms = chosenPut ? protectionPriceAtoms(chosenPut.maximumAmount) : null;
  const incrementAtoms = chosenPut ? protectionPriceAtoms(chosenPut.sizeIncrement) : null;
  let putSizeError: string | null = null;
  if (chosenPut) {
    if (sizeAtoms === null || sizeAtoms <= BigInt(0)) putSizeError = "Enter a positive put size.";
    else if (minimumAtoms !== null && sizeAtoms < minimumAtoms) putSizeError = `Minimum put size is ${chosenPut.minimumAmount}.`;
    else if (maximumAtoms !== null && sizeAtoms > maximumAtoms) putSizeError = `Maximum put size is ${chosenPut.maximumAmount}.`;
    else if (incrementAtoms !== null && incrementAtoms > BigInt(0) && sizeAtoms % incrementAtoms !== BigInt(0)) putSizeError = `Use put size increments of ${chosenPut.sizeIncrement}.`;
    else if (premium === null || askSize === null) putSizeError = "A fresh ask with visible size is required.";
    else if (sizeAtoms > askSize) putSizeError = `Only ${tickerFeed.data?.askSize} is visible at the best ask.`;
  }
  const strikeAtoms = chosenPut ? protectionPriceAtoms(chosenPut.strike) : null;
  const payoutPerUnit = strikeAtoms !== null && scenarioAtoms !== null && strikeAtoms > scenarioAtoms
    ? strikeAtoms - scenarioAtoms : BigInt(0);
  const premium36 = premium !== null && sizeAtoms !== null && putSizeError === null ? sizeAtoms * premium : null;
  const payout36 = chosenPut !== null && strikeAtoms !== null && scenarioAtoms !== null && sizeAtoms !== null && putSizeError === null
    ? sizeAtoms * payoutPerUnit : null;
  const accountingSymbol = marketAssetLabel(group.accountingAsset.assetId).toUpperCase();
  const putCurrencyMatches = chosenPut !== null && chosenPut.quoteAsset.toUpperCase() === accountingSymbol;
  const premiumQuoteAtoms = premium36 !== null && putCurrencyMatches
    ? atoms36ToQuoteAtoms(premium36, group.accountingAsset.decimals, true) : null;
  const payoutQuoteAtoms = payout36 !== null && putCurrencyMatches
    ? atoms36ToQuoteAtoms(payout36, group.accountingAsset.decimals, false) : null;
  const validReduction = WHOLE_PERCENT.test(reductionPercent) && reductionPercent !== "0";
  const reducedLoss = (() => {
    if (!validReduction) return null;
    try {
      const remainingBps = BigInt(10_000) - BigInt(reductionPercent) * BigInt(100);
      const scaled = group.positions.flatMap((position) => {
        const quantity = position.quantityBaseAtoms;
        const absolute = quantity < BigInt(0) ? -quantity : quantity;
        const remaining = (absolute * remainingBps) / BigInt(10_000);
        const scaledQuantity = quantity < BigInt(0) ? -remaining : remaining;
        return scaledQuantity === BigInt(0) ? [] : [{ ...position, quantityBaseAtoms: scaledQuantity }];
      });
      return stressPortfolio(scaled, scenario, group.accountingAsset).lossQuoteAtoms;
    } catch { return null; }
  })();
  const symbol = marketAssetLabel(group.accountingAsset.assetId).toUpperCase() || "QUOTE";
  const decimals = group.accountingAsset.decimals;
  const amount = (atoms: bigint) => formatAtomicAmount(atoms, decimals, symbol);
  const putAmount = (atoms36: bigint | null, roundUp = false) => atoms36 === null ? "Unavailable"
    : putCurrencyMatches ? amount(atoms36ToQuoteAtoms(atoms36, decimals, roundUp))
      : formatAtomicAmount(atoms36, 36, chosenPut?.quoteAsset ?? symbol);
  return (
    <div className={`${styles.cardBody} ${styles.lifecycleForm}`} aria-labelledby="protection-planner-title">
      <div className={styles.subhead}>
        <h3 id="protection-planner-title">Protection comparison</h3>
        <p>Compare modeled responses to the same stress loss. This planner does not sign a hedge; reduction bounds are validated below and any option order needs a separate qualified execution route.</p>
      </div>
      <div className={styles.scenarioGrid}>
        <label className={styles.field}>
          <span>Stressed underlying</span>
          <select value={effectiveUnderlyingId} onChange={(event) => { setUnderlyingId(event.target.value); setPutId(""); }}>
            {group.underlyingIds.map((id) => <option key={id} value={id}>{marketAssetLabel(id).toUpperCase()}</option>)}
          </select>
        </label>
        {chosenPut ? <label className={styles.field}>
          <span>Testnet put</span>
          <select value={chosenPut.id} onChange={(event) => setPutId(event.target.value)}>
            {puts.map((option) => <option key={option.id} value={option.id}>{option.id}</option>)}
          </select>
        </label> : null}
        <label className={styles.field}>
          <span>Put size</span>
          <input inputMode="decimal" value={putSize} disabled={chosenPut === null}
            onChange={(event) => setPutSize(event.target.value)} aria-invalid={putSizeError !== null} />
        </label>
      </div>
      {options.loading ? <p className={styles.caption}>Reading testnet put contracts for {ticker}.</p> : null}
      {options.error ? <p className={styles.noticeError}>Testnet put contracts are unavailable or stale.</p> : null}
      {!validTicker ? <p className={styles.caption}>No short Derive ticker can be derived for this underlying, so no put is compared.</p> : null}
      {validTicker && netQuantity <= BigInt(0) ? <p className={styles.caption}>This underlying is net short or flat in the verified snapshot, so a long put is not compared as downside protection.</p> : null}
      {validTicker && netQuantity > BigInt(0) && !options.loading && !options.error && puts.length === 0
        ? <p className={styles.caption}>No active testnet put was returned for {ticker}.</p> : null}
      {tickerFeed.error ? <p className={styles.noticeError}>The selected put ticker is unavailable.</p> : null}
      {putSizeError ? <p className={styles.noticeError}>{putSizeError}</p> : null}
      <div className={styles.scenarioResults}>
        <div><span>No hedge modeled loss</span><strong>{amount(result.lossQuoteAtoms)}</strong></div>
        <div><span>Reduce by {validReduction ? `${reductionPercent}%` : "selected %"} modeled loss</span><strong>{reducedLoss === null ? "Unavailable" : amount(reducedLoss)}</strong></div>
        <div><span>Put premium at fresh ask</span><strong>{putAmount(premium36, true)}</strong></div>
        <div><span>Put payout at shocked price</span><strong>{putAmount(payout36)}</strong></div>
        <div><span>Net modeled loss if put pays</span><strong>{premiumQuoteAtoms !== null && payoutQuoteAtoms !== null
          ? amount(result.lossQuoteAtoms + premiumQuoteAtoms - payoutQuoteAtoms) : "Not netted"}</strong></div>
        <div><span>Modeled loss if put misses</span><strong>{premiumQuoteAtoms !== null
          ? amount(result.lossQuoteAtoms + premiumQuoteAtoms) : "Not netted"}</strong></div>
        <div className={styles.scenarioWide}>
          <span>Put terms</span>
          <strong>{chosenPut && strikeAtoms !== null
            ? `${chosenPut.id} / strike ${chosenPut.strike} ${chosenPut.quoteAsset} / expires ${new Date(chosenPut.expiresAtMs).toLocaleString()}${tickerFeed.data ? ` / ticker ${new Date(tickerFeed.data.observedAtMs).toLocaleTimeString()}` : ""}`
            : "No fresh put terms available"}</strong>
        </div>
      </div>
      {chosenPut && !putCurrencyMatches ? <p className={styles.evidenceNote}>The put is quoted in {chosenPut.quoteAsset}, while this scenario is accounted in {symbol}; amounts are shown separately and are not netted.</p> : null}
    </div>
  );
}

const PRICE_E8 = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,8})?$/;
const ATOMS = /^(?:0|[1-9]\d{0,17})(?:\.\d{1,6})?$/;
const BPS = /^(?:0|[1-9]\d{0,4})$/;
const LEVERAGE = /^[1-9]\d?(?:\.\d{1,2})?$/;

function priceE8(value: string): bigint | null {
  if (!PRICE_E8.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole!) * BigInt(10) ** BigInt(8) + BigInt(fraction.padEnd(8, "0"));
}
function atoms(value: string, decimals: number): bigint | null {
  if (!ATOMS.test(value) || (value.split(".")[1]?.length ?? 0) > decimals) return null;
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole!) * BigInt(10) ** BigInt(decimals) + BigInt(fraction.padEnd(decimals, "0"));
}

function LiquidationCoverCheck({ group }: { group: PortfolioScenarioGroup }) {
  const [direction, setDirection] = useState<"up" | "down">("up");
  const [margin, setMargin] = useState("100");
  const [leverage, setLeverage] = useState("10");
  const [entry, setEntry] = useState("100");
  const [maintenance, setMaintenance] = useState("250");
  const [level, setLevel] = useState("93");
  const decimals = group.accountingAsset.decimals;
  const symbol = marketAssetLabel(group.accountingAsset.assetId).toUpperCase();
  const marginAtoms = atoms(margin, decimals);
  const leverageBps = LEVERAGE.test(leverage) ? BigInt(Math.round(Number(leverage) * 100)) * BigInt(100) : null;
  const entryE8 = priceE8(entry);
  const maintenanceBps = BPS.test(maintenance) ? BigInt(maintenance) : null;
  const levelE8 = priceE8(level);
  const position: CoverPosition | null = marginAtoms !== null && marginAtoms > BigInt(0)
    && leverageBps !== null && leverageBps >= BigInt(10_000) && leverageBps <= BigInt(200_000)
    && entryE8 !== null && entryE8 > BigInt(0) && maintenanceBps !== null && maintenanceBps <= BigInt(10_000)
    ? { direction, marginAtoms, notionalAtoms: (marginAtoms * leverageBps) / BigInt(10_000),
      entryPriceE8: entryE8, maintenanceBps } : null;
  const liq = position === null ? null : coverLiquidationPrice(position);
  const clears = position !== null && levelE8 !== null ? coverClearsLiquidation(position, levelE8) : null;
  const liquidatableNow = position !== null && levelE8 !== null ? isCoverLiquidatable(position, levelE8) : null;
  return (
    <div className={`${styles.cardBody} ${styles.lifecycleForm}`} aria-labelledby="cover-check-title">
      <div className={styles.subhead}>
        <h3 id="cover-check-title">Liquidation cover check</h3>
        <p>Proves that any price which liquidates a leveraged position has first touched the hedge level. This is the exact boundary check a refund or protective payout must satisfy.</p>
      </div>
      <div className={styles.scenarioGrid}>
        <label className={styles.field}><span>Direction</span><select value={direction} onChange={(e) => setDirection(e.target.value === "down" ? "down" : "up")}>
          <option value="up">Long</option><option value="down">Short</option>
        </select></label>
        <label className={styles.field}><span>Margin ({symbol})</span><input inputMode="decimal" value={margin} onChange={(e) => setMargin(e.target.value)} aria-invalid={marginAtoms === null} /></label>
        <label className={styles.field}><span>Leverage (1x to 20x)</span><input inputMode="decimal" value={leverage} onChange={(e) => setLeverage(e.target.value)} aria-invalid={leverageBps === null} /></label>
        <label className={styles.field}><span>Entry price</span><input inputMode="decimal" value={entry} onChange={(e) => setEntry(e.target.value)} aria-invalid={entryE8 === null} /></label>
        <label className={styles.field}><span>Maintenance (bps)</span><input inputMode="numeric" value={maintenance} onChange={(e) => setMaintenance(e.target.value)} aria-invalid={maintenanceBps === null} /></label>
        <label className={styles.field}><span>Hedge level</span><input inputMode="decimal" value={level} onChange={(e) => setLevel(e.target.value)} aria-invalid={levelE8 === null} /></label>
      </div>
      <div className={styles.scenarioResults}>
        <div><span>Display liquidation price</span><strong>{liq === null ? "Unavailable" : formatUnits(liq, 8)}</strong></div>
        <div><span>Liquidatable at hedge level</span><strong>{liquidatableNow === null ? "Unavailable" : liquidatableNow ? "Yes" : "No"}</strong></div>
        <div><span>Liquidation clears hedge level</span><strong>{clears === null ? "Enter valid terms" : clears ? "Proven" : "Not proven"}</strong></div>
      </div>
      <p className={styles.evidenceNote}>A proven check means liquidation cannot occur before the hedge level is touched. This is a local proof over the entered terms; it does not sign or submit a hedge.</p>
    </div>
  );
}

export function PortfolioScenarioLab({ rows, baseUrl }: { rows: readonly PortfolioIntelligenceRow[]; baseUrl: string | null }) {
  const withRisk = rows.filter((row) => row.scenarioGroups.length > 0);
  const [strategyId, setStrategyId] = useState("");
  const [assetId, setAssetId] = useState("");
  const [priceShockPercent, setPriceShockPercent] = useState("-20");
  const [closeCostPercent, setCloseCostPercent] = useState("200");
  const [failedDependencies, setFailedDependencies] = useState<readonly string[]>([]);
  const [triggerPercent, setTriggerPercent] = useState("10");
  const [reductionPercent, setReductionPercent] = useState("25");
  const [deRisk, setDeRisk] = useState<Readonly<{ strategyId: string; steps: readonly DeRiskStep[] }> | null>(null);
  const [deRiskBusy, setDeRiskBusy] = useState(false);
  const [deRiskError, setDeRiskError] = useState<string | null>(null);
  const selected = withRisk.find((row) => row.strategyId === strategyId) ?? withRisk[0] ?? null;
  const group = selected?.scenarioGroups.find((candidate) => candidate.accountingAsset.assetId === assetId)
    ?? selected?.scenarioGroups[0] ?? null;
  const validShock = SIGNED_PERCENT.test(priceShockPercent)
    && Number(priceShockPercent) > -100 && Number(priceShockPercent) <= 500;
  const validCloseCost = POSITIVE_PERCENT.test(closeCostPercent)
    && Number(closeCostPercent) >= 100 && Number(closeCostPercent) <= 1000;
  const scenario = group === null ? null : {
    scenarioId: "terminal-custom-stress",
    priceShocksBps: group.underlyingIds.map((underlyingId) => ({
      underlyingId,
      shockBps: SIGNED_PERCENT.test(priceShockPercent) ? BigInt(priceShockPercent) * BigInt(100) : BigInt(0),
    })),
    closeCostMultiplierBps: POSITIVE_PERCENT.test(closeCostPercent) ? BigInt(closeCostPercent) * BigInt(100) : BigInt(10_000),
    failedDependencyIds: failedDependencies.filter((dependency) => group.dependencyIds.includes(dependency)),
  };
  const result = group !== null && scenario !== null && validShock && validCloseCost
    ? stressPortfolio(group.positions, scenario, group.accountingAsset) : null;

  const validTrigger = WHOLE_PERCENT.test(triggerPercent);
  const validReduction = WHOLE_PERCENT.test(reductionPercent) && reductionPercent !== "0";
  // Fresh signed evidence is the only certainty the terminal can attest; anything else asks the planner to lock.
  const stateCertain = selected !== null && selected.riskStatus === "observed"
    && selected.positionAgeMs !== null && selected.positionAgeMs <= CERTAIN_EVIDENCE_MS;

  const validateDeRisk = async () => {
    if (baseUrl === null || selected === null || !validTrigger || !validReduction) return;
    setDeRiskBusy(true);
    setDeRiskError(null);
    setDeRisk(null);
    try {
      const actions = await new NaryxClient({ baseUrl }).validateDeRisk({
        positions: selected.positions,
        policy: { triggerLiquidationDistanceBps: BigInt(triggerPercent) * BigInt(100), reductionBps: BigInt(reductionPercent) * BigInt(100) },
        stateCertain,
      });
      setDeRisk({ strategyId: selected.strategyId, steps: deRiskSteps(actions, selected.positions) });
    } catch (error) {
      setDeRiskError(error instanceof NaryxApiError && error.status === 503
        ? "This service does not validate de-risk plans."
        : error instanceof Error ? error.message : "De-risk validation failed.");
    } finally {
      setDeRiskBusy(false);
    }
  };

  if (withRisk.length === 0) return null;
  const symbol = group?.accountingAsset.assetId.toUpperCase() ?? "QUOTE";
  const decimals = group?.accountingAsset.decimals ?? 0;

  return (
    <section className={styles.card} aria-labelledby="scenario-lab-title">
      <div className={styles.cardHead}>
        <div>
          <h2 id="scenario-lab-title">Portfolio scenario lab</h2>
          <p>Replay custom price, liquidity, and dependency shocks against locally verified position snapshots.</p>
        </div>
        <span className={styles.pillWarn}>Modeled, not executable</span>
      </div>
      <div className={`${styles.cardBody} ${styles.scenarioGrid}`}>
        <label className={styles.field}>
          <span>Strategy account</span>
          <select value={selected?.strategyId ?? ""} onChange={(event) => { setStrategyId(event.target.value); setAssetId(""); setFailedDependencies([]); }}>
            {withRisk.map((row) => <option key={row.strategyId} value={row.strategyId}>{short(row.strategyId)}</option>)}
          </select>
        </label>
        <label className={styles.field}>
          <span>Accounting asset</span>
          <select value={group?.accountingAsset.assetId ?? ""} onChange={(event) => { setAssetId(event.target.value); setFailedDependencies([]); }}>
            {selected?.scenarioGroups.map((candidate) => <option key={candidate.accountingAsset.assetId} value={candidate.accountingAsset.assetId}>{candidate.accountingAsset.assetId.toUpperCase()}</option>)}
          </select>
        </label>
        <label className={styles.field}>
          <span>Uniform price shock (%)</span>
          <input inputMode="numeric" value={priceShockPercent} onChange={(event) => setPriceShockPercent(event.target.value)} aria-invalid={!validShock} />
        </label>
        <label className={styles.field}>
          <span>Close-cost multiplier (%)</span>
          <input inputMode="numeric" value={closeCostPercent} onChange={(event) => setCloseCostPercent(event.target.value)} aria-invalid={!validCloseCost} />
        </label>
        {group && group.dependencyIds.length > 0 ? (
          <fieldset className={styles.scenarioDependencies}>
            <legend>Failed dependencies</legend>
            {group.dependencyIds.map((dependency) => (
              <label key={dependency}>
                <input
                  type="checkbox"
                  checked={failedDependencies.includes(dependency)}
                  onChange={(event) => setFailedDependencies(event.target.checked
                    ? [...failedDependencies, dependency]
                    : failedDependencies.filter((candidate) => candidate !== dependency))}
                />
                {dependency}
              </label>
            ))}
          </fieldset>
        ) : null}
      </div>
      {result ? (
        <div className={styles.scenarioResults}>
          <div><span>Marked PnL</span><strong>{formatAtomicAmount(result.markPnlQuoteAtoms, decimals, symbol)}</strong></div>
          <div><span>Stressed close cost</span><strong>{formatAtomicAmount(result.stressedCloseCostQuoteAtoms, decimals, symbol)}</strong></div>
          <div><span>Modeled loss</span><strong>{formatAtomicAmount(result.lossQuoteAtoms, decimals, symbol)}</strong></div>
          <div><span>Unclosable positions</span><strong>{result.unclosableSnapshotIds.length}</strong></div>
          <div className={styles.scenarioWide}>
            <span>Risk-domain attribution</span>
            <strong>{result.pnlByRiskDomain.map((domain) => `${domain.riskDomainId}: ${formatAtomicAmount(domain.pnlQuoteAtoms, decimals, symbol)}`).join("; ") || "No marked exposure"}</strong>
          </div>
        </div>
      ) : (
        <p className={styles.noticeError}>Price shock must be greater than -100% and at most 500%. Close cost must be 100% to 1,000%.</p>
      )}
      {baseUrl !== null && group !== null && scenario !== null && result !== null ? (
        <ProtectionPlanner
          key={`${selected?.strategyId ?? "strategy"}:${group.accountingAsset.assetId}`}
          baseUrl={baseUrl}
          group={group}
          result={result}
          scenario={scenario}
          reductionPercent={reductionPercent}
        />
      ) : null}
      {group !== null ? <LiquidationCoverCheck key={group.accountingAsset.assetId} group={group} /> : null}
      {baseUrl !== null && selected !== null ? (
        <div className={`${styles.cardBody} ${styles.lifecycleForm}`}>
          <div className={styles.subhead}>
            <h3>Coordinated de-risk plan</h3>
            <p>The server plans pre-authorized risk reduction for this strategy&apos;s verified positions. The plan is advisory: nothing is signed or submitted.</p>
          </div>
          <div className={styles.scenarioGrid}>
            <label className={styles.field}>
              <span>Trigger: liquidation distance below (%)</span>
              <input inputMode="numeric" value={triggerPercent} onChange={(event) => { setTriggerPercent(event.target.value); setDeRisk(null); }} aria-invalid={!validTrigger} />
            </label>
            <label className={styles.field}>
              <span>Reduce linked legs by (%)</span>
              <input inputMode="numeric" value={reductionPercent} onChange={(event) => { setReductionPercent(event.target.value); setDeRisk(null); }} aria-invalid={!validReduction} />
            </label>
          </div>
          <div className={styles.lifecycleActions}>
            <p>{stateCertain
              ? "Position evidence is signed and under five minutes old, so it is sent as certain state."
              : "Position evidence is missing or older than five minutes, so it is sent as uncertain and the planner can only lock for manual recovery."}{" "}
              Open risk-increasing orders are not known to this page and are not included.</p>
            <button type="button" className={styles.ghost} disabled={deRiskBusy || !validTrigger || !validReduction} onClick={() => void validateDeRisk()}>
              {deRiskBusy ? "Validating" : "Validate de-risk plan"}
            </button>
          </div>
          {!validTrigger || !validReduction ? <p className={styles.noticeError}>Trigger must be 0% to 100% and reduction 1% to 100%, in whole percent.</p> : null}
          {deRiskError ? <p className={styles.noticeError} role="status">{deRiskError}</p> : null}
          {deRisk !== null && deRisk.strategyId === selected.strategyId ? (
            deRisk.steps.length === 0
              ? <p className={styles.noticeOk} role="status">No action: no leg is within the trigger distance of liquidation.</p>
              : (
                <ol className={styles.deRiskSteps} aria-label="Advisory de-risk plan">
                  {deRisk.steps.map((step) => <li key={step.key}><strong>{step.title}</strong> <span>{step.detail}</span></li>)}
                </ol>
              )
          ) : null}
          <p className={styles.evidenceNote}>Portfolio optimization ranks solver route candidates for this account. The terminal does not receive candidate routes yet, so it cannot request an optimization here.</p>
        </div>
      ) : null}
    </section>
  );
}
