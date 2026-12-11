/**
 * Whether a hedge level actually covers a leveraged position's liquidation.
 *
 * Checks the invariant that any price which liquidates the position must
 * already have touched the hedge level. With a monotone liquidation boundary,
 * probing one price unit beyond the level and finding the position still
 * solvent proves that every liquidating price is at or beyond the level. All
 * terms are integers; PnL rounds against the trader.
 */

export type CoverDirection = "up" | "down";

export type CoverPosition = Readonly<{
  direction: CoverDirection;
  marginAtoms: bigint;
  notionalAtoms: bigint;
  entryPriceE8: bigint;
  maintenanceBps: bigint;
}>;

const BPS = 10_000n;

/** PnL in collateral base units, floored so a loss is never understated. */
export function coverPnl(position: CoverPosition, markPriceE8: bigint): bigint | null {
  if (position.entryPriceE8 <= BigInt(0)) return null;
  const diff = markPriceE8 - position.entryPriceE8;
  const signed = position.direction === "up" ? diff : -diff;
  const numerator = position.notionalAtoms * signed;
  const denominator = position.entryPriceE8;
  const quotient = numerator / denominator;
  return numerator < BigInt(0) && quotient * denominator !== numerator ? quotient - BigInt(1) : quotient;
}

/** Maintenance requirement on entry notional. */
export function coverMaintenance(position: CoverPosition): bigint {
  return (position.notionalAtoms * position.maintenanceBps) / BPS;
}

/** Equity at a price; negative means the position is fully impaired. */
export function coverEquity(position: CoverPosition, markPriceE8: bigint): bigint | null {
  const pnl = coverPnl(position, markPriceE8);
  return pnl === null ? null : position.marginAtoms + pnl;
}

/** Liquidatable when equity is at or below maintenance on entry notional. */
export function isCoverLiquidatable(position: CoverPosition, markPriceE8: bigint): boolean | null {
  const equity = coverEquity(position, markPriceE8);
  return equity === null ? null : equity <= coverMaintenance(position);
}

/**
 * Display-only liquidation price. For a long (`up`) the level is below entry;
 * for a short (`down`) it is above. Returns null when notional is zero.
 */
export function coverLiquidationPrice(position: CoverPosition): bigint | null {
  if (position.notionalAtoms <= BigInt(0)) return null;
  const buffer = position.marginAtoms - coverMaintenance(position);
  const delta = (position.entryPriceE8 * buffer) / position.notionalAtoms;
  const price = position.direction === "up"
    ? position.entryPriceE8 - delta
    : position.entryPriceE8 + delta;
  return price < BigInt(0) ? BigInt(0) : price;
}

/**
 * At one price unit beyond the level, the position must not be liquidatable.
 * A long's hedge level must sit below entry; a short's must sit above entry.
 * Passing means a liquidation cannot happen before the hedge level is touched.
 */
export function coverClearsLiquidation(position: CoverPosition, levelPriceE8: bigint): boolean {
  const probe = position.direction === "up"
    ? levelPriceE8 + BigInt(1)
    : levelPriceE8 - (levelPriceE8 > BigInt(0) ? BigInt(1) : BigInt(0));
  if (position.direction === "up" ? position.entryPriceE8 <= levelPriceE8 : position.entryPriceE8 >= levelPriceE8 || levelPriceE8 === BigInt(0)) {
    return false;
  }
  return isCoverLiquidatable(position, probe) === false;
}
