import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coverQuoteTypedData } from '@naryx/sdk';
import { recoverTypedDataAddress, stringToHex, type Hex } from 'viem';
import { createStockCoverQuoter, StockCoverQuoteError, type StockCoverReads } from '../src/stock-cover-quoter.js';

const KEY = '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d';
const COVER = '0x5FbDB2315678afecb367f032d93F642f64180aa3';
const NOW = 1_797_001_234n;
const closes = Array.from({ length: 48 }, (_, index) => 100 * (1 + 0.01 * Math.sin(index)));
const request = { buyer: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8', ticker: 'NVDA', direction: 'down', levelE8: '9000000000',
  payoutAtoms: '100000000', horizonSeconds: '86400' };

function reads(overrides: Partial<{ price: bigint; publishTime: bigint; low: bigint; high: bigint; posts: bigint; closes: number[] }> = {}) {
  const calls: unknown[][] = [];
  const port: StockCoverReads = {
    relayPrice: async (symbol: Hex) => { calls.push(['price', symbol]); return { priceE8: overrides.price ?? 10_000_000_000n, publishTime: overrides.publishTime ?? NOW - 10n }; },
    relayExtremes: async (symbol, from, to) => { calls.push(['extremes', symbol, from, to]);
      return { lowE8: overrides.low ?? 0n, highE8: overrides.high ?? 0n, posts: overrides.posts ?? 0n }; },
    hourlyCloses: async () => overrides.closes ?? closes,
  };
  return { port, calls };
}

const quoter = (port: StockCoverReads) => createStockCoverQuoter({ chainId: 31_337, cover: COVER, quoterKey: KEY, reads: port,
  nowSeconds: () => NOW, nonce: () => 42n });

test('signs a quote over the current window that recovers to the quoter', async () => {
  const { port, calls } = reads({ posts: 3n, low: 9_500_000_000n, high: 10_100_000_000n });
  const signer = quoter(port);
  const signed = await signer.quote(request);
  const hour = NOW / 3_600n * 3_600n;
  assert.deepEqual(calls[1], ['extremes', stringToHex('NVDA', { size: 32 }), hour, hour + 3_600n]);
  assert.equal(signed.quote.startHour, hour.toString());
  assert.equal(signed.quote.nonce, '42');
  assert.equal(signed.quote.expiry, (NOW + 120n).toString());
  assert.equal(signed.spotE8, '10000000000');
  const quote = Object.fromEntries(Object.entries(signed.quote).map(([key, value]) =>
    [key, key === 'buyer' || key === 'symbol' || key === 'direction' ? value : BigInt(value)])) as never;
  assert.equal(await recoverTypedDataAddress({ ...coverQuoteTypedData(31_337, COVER, quote), signature: signed.signature }), signer.quoter);
});

test('refuses stale prices, flat history, touched windows and malformed requests', async () => {
  const reject = async (port: StockCoverReads, body: typeof request, code: string) =>
    assert.rejects(quoter(port).quote(body), (error: unknown) => error instanceof StockCoverQuoteError && error.code === code);
  await reject(reads({ publishTime: NOW - 181n }).port, request, 'STALE_PRICE');
  await reject(reads({ price: 0n }).port, request, 'STALE_PRICE');
  await reject(reads({ closes: [1, 1, 1, 1] }).port, request, 'NO_VOLATILITY');
  await reject(reads({ closes: [1] }).port, request, 'NO_VOLATILITY');
  await reject(reads({ posts: 1n, low: 9_000_000_000n, high: 10_000_000_000n }).port, request, 'ALREADY_TOUCHED');
  await reject(reads().port, { ...request, levelE8: '11000000000' }, 'WRONG_SIDE');
  await reject(reads({ closes: [1, 3, 1, 3, 1, 3] }).port, request, 'NOT_QUOTABLE');
  for (const bad of [{ buyer: '0x1' }, { ticker: 'nvda' }, { direction: 'sideways' }, { levelE8: '0' }, { levelE8: (1n << 64n).toString() },
    { payoutAtoms: '01' }, { horizonSeconds: '86401' }, { horizonSeconds: '-5' }]) {
    await reject(reads().port, { ...request, ...bad }, 'INVALID_REQUEST');
  }
});

test('an upward cover respects recorded highs', async () => {
  const up = { ...request, direction: 'up', levelE8: '11000000000' };
  assert.ok((await quoter(reads({ posts: 2n, low: 9_900_000_000n, high: 10_999_999_999n }).port).quote(up)).signature);
  await assert.rejects(quoter(reads({ posts: 2n, low: 9_900_000_000n, high: 11_000_000_000n }).port).quote(up),
    (error: unknown) => error instanceof StockCoverQuoteError && error.code === 'ALREADY_TOUCHED');
});
