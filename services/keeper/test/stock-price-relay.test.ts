import assert from 'node:assert/strict';
import test from 'node:test';
import { hexToString } from 'viem';
import { decimalToE8, phoenixRelayUpdates } from '../src/stock-price-relay.js';

test('decimals convert to E8 exactly with half-up rounding', () => {
  assert.equal(decimalToE8('128.61'), 12_861_000_000n);
  assert.equal(decimalToE8(1.07869), 107_869_000n);
  assert.equal(decimalToE8('0.000000005'), 1n);
  assert.equal(decimalToE8('0.000000004'), null);
  assert.equal(decimalToE8('3717.123456789'), 371_712_345_679n);
  assert.equal(decimalToE8('184467440737.09551615'), (1n << 64n) - 1n);
  assert.equal(decimalToE8('184467440737.09551616'), null);
  for (const bad of [-1, 0, '0', '-1', '1e5', '01', '1.', '', Number.NaN, Infinity, 1e21, null, {}]) assert.equal(decimalToE8(bad), null);
});

test('relay updates keep requested, well-formed, non-future marks once per ticker', () => {
  const now = 1_797_000_000n;
  const updates = phoenixRelayUpdates({ markets: [
    { symbol: 'NVDA', mark_price: 128.61, timestamp_ms: '1797000000000' },
    { symbol: 'NVDA', mark_price: 1, timestamp_ms: '1797000000000' },
    { symbol: 'GOLD', mark_price: 3717.5, timestamp_ms: '1797000030999' },
    { symbol: 'BTC', mark_price: 46722, timestamp_ms: '1797000000000' },
    { symbol: 'TSLA', mark_price: 300, timestamp_ms: '1797000031000' },
    { symbol: 'WTIOIL', mark_price: 77, timestamp_ms: '1796999879000' },
    { symbol: 'AAPL', mark_price: 'x', timestamp_ms: '1797000000000' },
    { symbol: 'MSFT', mark_price: 400, timestamp_ms: 1797000000000 },
    { symbol: 'SPY', mark_price: 700, timestamp_ms: '0' },
    null, 'row',
  ] }, ['NVDA', 'GOLD', 'TSLA', 'WTIOIL', 'AAPL', 'MSFT', 'SPY', 'bad ticker'], now);
  assert.deepEqual(updates.map((row) => [hexToString(row.symbol, { size: 32 }), row.priceE8, row.publishTime]),
    [['NVDA', 12_861_000_000n, now], ['GOLD', 371_750_000_000n, now + 30n]]);
  assert.deepEqual(phoenixRelayUpdates(null, ['NVDA'], now), []);
  assert.deepEqual(phoenixRelayUpdates({ markets: 'x' }, ['NVDA'], now), []);
});
