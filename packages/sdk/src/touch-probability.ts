const YEAR_SECONDS = 365 * 24 * 3600;

function normalCdf(x: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const poly = t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  const tail = Math.exp(-x * x / 2) / Math.sqrt(2 * Math.PI) * poly;
  return x >= 0 ? 1 - tail : tail;
}

/**
 * Annualized volatility from consecutive closes sampled every periodSeconds, using the sample standard deviation of
 * log returns. Returns null with fewer than two returns or any non-positive close.
 */
export function realizedVolatility(closes: readonly number[], periodSeconds: number): number | null {
  if (!(periodSeconds > 0) || closes.length < 3 || closes.some((value) => !Number.isFinite(value) || value <= 0)) return null;
  const returns = closes.slice(1).map((value, index) => Math.log(value / closes[index]!));
  const mean = returns.reduce((sum, value) => sum + value, 0) / returns.length;
  const variance = returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (returns.length - 1);
  return Math.sqrt(variance * YEAR_SECONDS / periodSeconds);
}

/**
 * Probability that a driftless (risk-neutral, zero-rate) geometric Brownian motion starting at spot touches level at
 * least once within horizonSeconds, by the reflection principle. A level at or beyond spot in the touch direction is
 * already touched.
 */
export function touchProbability(input: { spot: number; level: number; volatility: number; horizonSeconds: number }): number | null {
  const { spot, level, volatility, horizonSeconds } = input;
  if (![spot, level, volatility, horizonSeconds].every(Number.isFinite) || spot <= 0 || level <= 0 || volatility < 0 || horizonSeconds < 0) return null;
  if (level === spot) return 1;
  const years = horizonSeconds / YEAR_SECONDS;
  const spread = volatility * Math.sqrt(years);
  if (spread === 0) return 0;
  const below = level < spot;
  const barrier = Math.log(level / spot) * (below ? 1 : -1);
  const drift = -volatility * volatility / 2 * (below ? 1 : -1);
  const probability = normalCdf((barrier - drift * years) / spread) + Math.exp(2 * drift * barrier / (volatility * volatility))
    * normalCdf((barrier + drift * years) / spread);
  return Math.min(1, Math.max(0, probability));
}

/**
 * Premium in collateral atoms for a cover paying payoutAtoms on touch: probability rounded up to a whole basis point, plus
 * a load in basis points, rounded up. Never below one atom and never at or above the payout.
 */
export function touchCoverPremium(probability: number, payoutAtoms: bigint, loadBps: number): bigint | null {
  if (!Number.isFinite(probability) || probability < 0 || probability > 1 || payoutAtoms <= 1n
    || !Number.isSafeInteger(loadBps) || loadBps < 0 || loadBps > 10_000) return null;
  const probabilityBps = BigInt(Math.ceil(probability * 10_000 - 1e-9));
  const numerator = payoutAtoms * probabilityBps * BigInt(10_000 + loadBps);
  const premium = (numerator + 99_999_999n) / 100_000_000n;
  const floored = premium < 1n ? 1n : premium;
  return floored >= payoutAtoms ? null : floored;
}
