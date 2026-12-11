import assert from 'node:assert/strict';
import test from 'node:test';
import type { MarketSession, WorkspaceEquity, WorkspacePerp } from '@naryx/protocol-types';
import { buildMarketUniverse } from '../src/market-universe.js';

const regular: MarketSession = { state: 'regular', externalPrice: true, label: 'Regular session' };
const perp = (symbol: string, name: string, assetClass: string | null, extra: Partial<WorkspacePerp> = {}): WorkspacePerp =>
  ({ symbol, name, assetClass, marketAccount: `${symbol}-acct`, venueStatus: 'active', earnings: [], ...extra });
const equity = (symbol: string, underlyingSymbol: string, name: string, extra: Partial<WorkspaceEquity> = {}): WorkspaceEquity =>
  ({ symbol, underlyingSymbol, name, issuerHalted: false, issuerSession: null, classification: null, deployments: [], ...extra });

test('merges every venue for an underlying into one row with perp stats taking priority', () => {
  const rows = buildMarketUniverse({
    perps: [perp('NVDA', 'NVIDIA', 'equities', { iconUrl: 'https://phoenixcdn.trade/nvda.svg', maxLeverage: 20, takerFeeBps: 3.5, tags: ['featured'] })],
    stats: [{ symbol: 'NVDA', markPrice: '100', oraclePrice: null, prevDayMarkPrice: '90', changeBps: 1111, openInterestBase: '3',
      dayVolumeUsd: '5000', fundingRateHourly: null, fundingRateAnnualized: '1.5', observedAtMs: 1, session: regular }],
    baseStocks: [equity('NVDAc', 'NVDA', 'NVIDIA Corp', { iconUrl: 'https://metadata.coinbase.com/nvda', navPrice: '1' })],
    xstocks: [equity('NVDAx', 'NVDA', 'NVIDIA xStock'), equity('NVDAx2', 'NVDA', 'Duplicate xStock')],
    optionUnderlyings: [{ currency: 'NVDA', spotPrice: '7', spotPrice24h: '6' }],
  });
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0], {
    ticker: 'NVDA', name: 'NVIDIA', assetClass: 'stock', iconUrl: 'https://phoenixcdn.trade/nvda.svg', featured: true, session: regular,
    price: 100, changeBps: 1111, dayVolumeUsd: 5000, openInterestUsd: 300, fundingAprPercent: 1.5, maxLeverage: 20, takerFeeBps: 3.5,
    perp: 'NVDA', baseStock: 'NVDAc', xstock: 'NVDAx', optionCurrency: 'NVDA', rateMarkets: 0, venues: 4,
  });
});

test('classifies ETFs, FX, commodities, indexes and aliased option and rate underlyings', () => {
  const rows = buildMarketUniverse({
    perps: [perp('SPY', 'S&P 500', 'equities', { tags: ['etf'] }), perp('EURUSD', 'Euro', 'fx'), perp('GOLD', 'Gold', 'commodities'),
      perp('BTC', 'Bitcoin', 'crypto')],
    xstocks: [equity('EWJx', 'EWJ', 'iShares MSCI Japan ETF xStock'), equity('TSLAx', 'TSLA', 'Tesla xStock')],
    baseStocks: [equity('WTIc', 'WTI', 'W&T Offshore')],
    optionUnderlyings: [{ currency: 'XAUT', spotPrice: '3700', spotPrice24h: null }, { currency: 'US500', spotPrice: '6000', spotPrice24h: '5940' },
      { currency: 'BTC', spotPrice: null, spotPrice24h: null }],
    fundingMarkets: [
      { id: 1, address: '0x1', name: 'BTC funding', symbol: 'BTC', underlying: 'BTC', fundingSource: null, spread: false, maturityAtMs: 0,
        settlementSeconds: null, nextSettlementAtMs: null, markApr: null, midApr: null, floatingApr: null },
      { id: 2, address: '0x2', name: 'Brent', symbol: 'BRENT', underlying: 'BRENTOIL', fundingSource: null, spread: false, maturityAtMs: 0,
        settlementSeconds: null, nextSettlementAtMs: null, markApr: null, midApr: null, floatingApr: null },
      { id: 3, address: '0x3', name: 'No underlying', symbol: 'X', underlying: null, fundingSource: null, spread: false, maturityAtMs: 0,
        settlementSeconds: null, nextSettlementAtMs: null, markApr: null, midApr: null, floatingApr: null },
    ],
  });
  const by = new Map(rows.map((row) => [row.ticker, row]));
  assert.deepEqual([...by.keys()].sort(), ['BRENTOIL', 'BTC', 'EURUSD', 'EWJ', 'GOLD', 'SPY', 'TSLA', 'US500', 'WTI']);
  assert.deepEqual([by.get('WTI')?.assetClass, by.get('WTI')?.baseStock, by.get('BRENTOIL')?.name], ['stock', 'WTIc', 'Brent crude oil']);
  assert.deepEqual(['SPY', 'EURUSD', 'GOLD', 'BTC', 'EWJ', 'TSLA', 'US500', 'BRENTOIL'].map((ticker) => by.get(ticker)?.assetClass),
    ['etf', 'fx', 'commodity', 'crypto', 'etf', 'stock', 'index', 'commodity']);
  assert.equal(by.get('GOLD')?.optionCurrency, 'XAUT');
  assert.equal(by.get('GOLD')?.price, 3700);
  assert.equal(by.get('GOLD')?.changeBps, null);
  assert.deepEqual([by.get('US500')?.name, by.get('US500')?.changeBps], ['US 500 index', 101]);
  assert.deepEqual([by.get('BTC')?.rateMarkets, by.get('BTC')?.venues, by.get('BTC')?.price], [1, 3, null]);
  assert.equal(by.get('EWJ')?.name, 'iShares MSCI Japan ETF');
});

test('sorts by volume, then venue coverage, then ticker, and tolerates empty or malformed input', () => {
  assert.deepEqual(buildMarketUniverse({}), []);
  const rows = buildMarketUniverse({
    perps: [perp('AAA', 'A', 'crypto'), perp('BBB', 'B', 'crypto'), perp('CCC', 'C', 'crypto')],
    stats: [{ symbol: 'BBB', markPrice: 'nan', oraclePrice: null, prevDayMarkPrice: null, changeBps: null, openInterestBase: '2',
      dayVolumeUsd: '10', fundingRateHourly: null, fundingRateAnnualized: '', observedAtMs: 1, session: regular }],
    xstocks: [equity('ZZZx', '', 'No underlying')],
    optionUnderlyings: [{ currency: 'CCC', spotPrice: '1', spotPrice24h: '0' }],
  });
  assert.deepEqual(rows.map((row) => row.ticker), ['BBB', 'CCC', 'AAA']);
  assert.deepEqual([rows[0]?.price, rows[0]?.openInterestUsd, rows[0]?.fundingAprPercent], [null, null, null]);
  assert.deepEqual([rows[1]?.price, rows[1]?.changeBps], [1, null]);
});
