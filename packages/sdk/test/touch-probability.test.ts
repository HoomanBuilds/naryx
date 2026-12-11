import assert from 'node:assert/strict';
import test from 'node:test';
import { realizedVolatility, touchCoverPremium, touchProbability } from '../src/touch-probability.js';

const YEAR = 365 * 24 * 3600;
const close = (actual: number | null, expected: number, tolerance = 5e-4) =>
  assert.ok(actual !== null && Math.abs(actual - expected) < tolerance, `${actual} vs ${expected}`);

test('touch probability matches the reflection-principle closed form in both directions', () => {
  close(touchProbability({ spot: 100, level: 90, volatility: 0.5, horizonSeconds: YEAR / 4 }), 0.70832);
  close(touchProbability({ spot: 100, level: 112, volatility: 0.8, horizonSeconds: YEAR / 10 }), 0.6167);
  const down = touchProbability({ spot: 100, level: 95, volatility: 0.4, horizonSeconds: 86_400 })!;
  const further = touchProbability({ spot: 100, level: 90, volatility: 0.4, horizonSeconds: 86_400 })!;
  const longer = touchProbability({ spot: 100, level: 95, volatility: 0.4, horizonSeconds: 7 * 86_400 })!;
  assert.ok(further < down && down < longer);
});

test('touch probability edges and invalid input', () => {
  assert.equal(touchProbability({ spot: 100, level: 100, volatility: 0.5, horizonSeconds: 3600 }), 1);
  assert.equal(touchProbability({ spot: 100, level: 90, volatility: 0, horizonSeconds: 3600 }), 0);
  assert.equal(touchProbability({ spot: 100, level: 90, volatility: 0.5, horizonSeconds: 0 }), 0);
  assert.equal(touchProbability({ spot: 100, level: 1e-9, volatility: 0.5, horizonSeconds: 3600 }), 0);
  close(touchProbability({ spot: 100, level: 99.999, volatility: 5, horizonSeconds: YEAR }), 1, 1e-3);
  for (const bad of [{ spot: 0, level: 1 }, { spot: 1, level: -1 }, { spot: Number.NaN, level: 1 }, { spot: 1, level: Infinity }]) {
    assert.equal(touchProbability({ ...bad, volatility: 0.5, horizonSeconds: 60 }), null);
  }
  assert.equal(touchProbability({ spot: 1, level: 2, volatility: -0.1, horizonSeconds: 60 }), null);
  assert.equal(touchProbability({ spot: 1, level: 2, volatility: 0.1, horizonSeconds: -1 }), null);
});

test('realized volatility annualizes the sample deviation of log returns', () => {
  const closes = [100, 101, 99, 102, 100];
  const returns = closes.slice(1).map((value, index) => Math.log(value / closes[index]!));
  const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
  const expected = Math.sqrt(returns.reduce((a, b) => a + (b - mean) ** 2, 0) / (returns.length - 1) * YEAR / 3600);
  close(realizedVolatility(closes, 3600), expected, 1e-12);
  assert.equal(realizedVolatility([1, 1, 1], 60), 0);
  assert.equal(realizedVolatility([100, 101], 3600), null);
  assert.equal(realizedVolatility([100, 0, 101], 3600), null);
  assert.equal(realizedVolatility([100, 101, 102], 0), null);
});

test('cover premium rounds the probability and load up and stays strictly inside the payout', () => {
  assert.equal(touchCoverPremium(0.12341, 1_000_000n, 0), 123_500n);
  assert.equal(touchCoverPremium(0.1234, 1_000_000n, 2_000), 148_080n);
  assert.equal(touchCoverPremium(0, 1_000_000n, 500), 1n);
  assert.equal(touchCoverPremium(0.00001, 3n, 0), 1n);
  assert.equal(touchCoverPremium(1, 1_000_000n, 0), null);
  assert.equal(touchCoverPremium(0.95, 1_000_000n, 1_000), null);
  for (const [probability, payout, load] of [[-0.1, 10n, 0], [1.1, 10n, 0], [Number.NaN, 10n, 0], [0.5, 1n, 0], [0.5, 10n, -1], [0.5, 10n, 10_001], [0.5, 10n, 1.5]] as const) {
    assert.equal(touchCoverPremium(probability, payout, load), null);
  }
});
