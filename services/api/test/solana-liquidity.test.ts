import assert from 'node:assert/strict';
import test from 'node:test';
import { COINGECKO_PRO, createSolanaLiquidity, measureHourlyDownside } from '../src/solana-liquidity.js';

const HOUR = 3_600_000;
const now = Date.UTC(2026, 11, 14, 12, 37);
const currentHour = Math.floor(now / HOUR) * HOUR;
const mint = 'So11111111111111111111111111111111111111112';
const usdc = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const pool = '5Vft3zLgyn7MgVRDbDghUP9fQ21HBxQceLy4bdrGmfeJ';
const other = 'HQ68QokPC1jNqBW8JGoSnkTYQw29NLBFnTSyXFjwtQW5';

function poolRow(address: string, base: string, quote: string) {
  return {
    attributes: { address, name: 'SOL / USDC', base_token_price_usd: '50.01', quote_token_price_usd: '50.02',
      reserve_in_usd: '5000000.54', volume_usd: { h24: '350000.59' } },
    relationships: { base_token: { data: { id: `solana_${base}` } }, quote_token: { data: { id: `solana_${quote}` } }, dex: { data: { id: 'orca' } } },
  };
}

test('limits the comparison to SOL or USDC pairings and reads the selected token side', async () => {
  const liquidity = createSolanaLiquidity(async () => ({ observedAtMs: now,
    body: JSON.stringify({ data: [poolRow(pool, usdc, mint), poolRow(other, other, mint), poolRow(usdc, other, pool)] }) }), COINGECKO_PRO);
  const result = await liquidity.pools(mint);
  assert.equal(result.source, 'CoinGecko API');
  assert.deepEqual(result.pools.map(({ address, priceUsd, reservesUsd }) => [address, priceUsd, reservesUsd]), [[pool, 50.02, 5000000.54]]);
  assert.equal(await liquidity.history(mint, other), null);
});

test('uses completed hourly candles and rejects invalid OHLC, gaps and duplicate hours', async () => {
  const requests: string[] = [];
  const rows = Array.from({ length: 25 }, (_, index) => [(currentHour - (24 - index) * HOUR) / 1_000, 100, 112, index === 15 ? 81 : 99, 100, 1000]);
  const invalid = rows[9]!.slice();
  invalid[3] = 0;
  rows[9] = invalid;
  rows.push(rows[15]!.slice());
  const liquidity = createSolanaLiquidity(async (url) => {
    requests.push(url);
    return { observedAtMs: now, body: JSON.stringify(url.includes('ohlcv')
      ? { data: { attributes: { ohlcv_list: rows } } }
      : { data: [poolRow(pool, mint, usdc)] }) };
  }, COINGECKO_PRO);
  const history = await liquidity.history(mint, pool);
  assert(history);
  assert.equal(history.candles.length, 23);
  assert.equal(history.hoursObserved, 21);
  assert.equal(history.worstDropBps, 1900);
  assert.match(requests[1]!, /currency=usd/);
  assert.match(requests[1]!, new RegExp(`token=${mint}`));
});

test('withholds sizing when only sparse, old or missing observations exist', () => {
  const bar = { startsAtMs: currentHour - 2 * HOUR, open: 1, high: 1, low: 1, close: 1, volumeUsd: 0 };
  assert.deepEqual(measureHourlyDownside([], currentHour), { hoursObserved: 0, worstDropBps: null });
  assert.deepEqual(measureHourlyDownside([bar, { ...bar, startsAtMs: currentHour - HOUR }], currentHour), { hoursObserved: 1, worstDropBps: null });
  assert.deepEqual(measureHourlyDownside(Array.from({ length: 25 }, (_, i) =>
    ({ ...bar, startsAtMs: currentHour - (50 - i) * HOUR })), currentHour), { hoursObserved: 0, worstDropBps: null });
});
