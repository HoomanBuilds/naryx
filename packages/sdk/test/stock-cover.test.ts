import assert from 'node:assert/strict';
import test from 'node:test';
import { hexToString, recoverTypedDataAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { coverQuoteDigest, coverQuoteTypedData, coverWindow, priceCoverQuote, stockSymbol, type PriceCoverInput } from '../src/stock-cover.js';

const buyer = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const contract = '0x5FbDB2315678afecb367f032d93F642f64180aa3';
const quoter = privateKeyToAccount('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d');
const base: PriceCoverInput = {
  buyer, ticker: 'NVDA', direction: 'down', levelE8: 90_00000000n, spotE8: 100_00000000n, payoutAtoms: 1_000_000_000n, volatility: 0.6,
  nowSeconds: 1_797_000_000n, horizonSeconds: 86_400n, loadBps: 1_500, quoteTtlSeconds: 120n, nonce: 7n,
};

test('symbols are right-padded bytes32 tickers', () => {
  assert.equal(stockSymbol('NVDA'), `0x4e564441${'0'.repeat(56)}`);
  assert.equal(hexToString(stockSymbol('EURUSD'), { size: 32 }), 'EURUSD');
  for (const bad of ['', 'nvda', 'BRK.B', 'A'.repeat(32)]) assert.throws(() => stockSymbol(bad));
});

test('cover windows start at the current hour, end on an hour boundary and cap at 24 hours', () => {
  assert.deepEqual(coverWindow(7_200n, 3_600n), { startHour: 7_200n, endHour: 10_800n });
  assert.deepEqual(coverWindow(7_201n, 3_600n), { startHour: 7_200n, endHour: 14_400n });
  assert.deepEqual(coverWindow(7_201n, 1n), { startHour: 7_200n, endHour: 10_800n });
  assert.deepEqual(coverWindow(7_201n, 86_400n), { startHour: 7_200n, endHour: 7_200n + 86_400n });
  assert.deepEqual(coverWindow(7_200n, 30n * 86_400n), { startHour: 7_200n, endHour: 7_200n + 86_400n });
  assert.throws(() => coverWindow(0n, 0n));
  assert.throws(() => coverWindow(-1n, 10n));
});

test('priced quotes are signed and recovered with the contract domain', async () => {
  const quote = priceCoverQuote(base);
  assert.ok(quote);
  assert.equal(quote.startHour % 3_600n, 0n);
  assert.equal(quote.endHour - quote.startHour, 86_400n);
  assert.equal(quote.expiry, base.nowSeconds + 120n);
  assert.equal(quote.direction, 0);
  assert.ok(quote.premiumAtoms > 0n && quote.premiumAtoms < quote.payoutAtoms);
  const typed = coverQuoteTypedData(84_532, contract, quote);
  const signature = await quoter.signTypedData(typed);
  assert.equal(await recoverTypedDataAddress({ ...typed, signature }), quoter.address);
  assert.notEqual(coverQuoteDigest(84_532, contract, quote), coverQuoteDigest(31_337, contract, quote));
  const higher = priceCoverQuote({ ...base, volatility: 1.2 });
  const closer = priceCoverQuote({ ...base, levelE8: 97_00000000n });
  assert.ok(higher && closer && higher.premiumAtoms > quote.premiumAtoms && closer.premiumAtoms > quote.premiumAtoms);
  assert.equal(priceCoverQuote({ ...base, direction: 'up', levelE8: 110_00000000n })?.direction, 1);
});

test('quotes are refused when already touched, on the wrong side, too likely or out of range', () => {
  assert.equal(priceCoverQuote({ ...base, windowLowE8: 90_00000000n }), null);
  assert.ok(priceCoverQuote({ ...base, windowLowE8: 90_00000001n }));
  assert.equal(priceCoverQuote({ ...base, direction: 'up', levelE8: 110_00000000n, windowHighE8: 110_00000000n }), null);
  assert.equal(priceCoverQuote({ ...base, levelE8: 100_00000000n }), null);
  assert.equal(priceCoverQuote({ ...base, direction: 'up' }), null);
  assert.equal(priceCoverQuote({ ...base, levelE8: 99_99000000n, volatility: 5 }), null);
  assert.equal(priceCoverQuote({ ...base, levelE8: 1n << 64n, spotE8: (1n << 64n) + 1n }), null);
  assert.equal(priceCoverQuote({ ...base, payoutAtoms: 1n << 128n }), null);
  assert.equal(priceCoverQuote({ ...base, quoteTtlSeconds: 0n }), null);
  assert.equal(priceCoverQuote({ ...base, nonce: -1n }), null);
  assert.equal(priceCoverQuote({ ...base, volatility: Number.NaN }), null);
  assert.equal(priceCoverQuote({ ...base, quoteTtlSeconds: 1_000_000n })?.expiry, 1_797_000_000n / 3_600n * 3_600n + 86_400n - 1n);
});
