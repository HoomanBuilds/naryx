import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { createMarketWorkspace } from '../src/market-workspace.js';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const fridayCashSession = Date.parse('2026-12-11T15:00:00Z');
const markets = [
  { symbol: 'NVDA', marketPubkey: 'nvda-market', marketStatus: 'active', takerFee: 0.00035, makerFee: 0.00005, isolatedOnly: false,
    leverageTiers: [{ maxLeverage: 20 }, { maxLeverage: 1 }], riskFactors: { maintenanceBps: 5000 },
    metadata: { assetClass: 'equities', calendar: { id: 'us_equities_extended' }, displayColor: '#76B900', description: 'GPU maker' } },
  { symbol: 'EURUSD', marketPubkey: 'eur-market', takerFee: 0.000035, leverageTiers: [{ maxLeverage: 100 }],
    metadata: { classifications: ['fx'], displayColor: 'red' } },
  { symbol: 'BTC', marketPubkey: 'btc-market', takerFee: 2, riskFactors: { maintenanceBps: 10_000 }, leverageTiers: [{ maxLeverage: 'x' }], metadata: { assetClass: 'crypto' } },
];
const calendar = { id: 'us_equities_extended', kind: 'equities', weekly_schedule: {
  Fri: { CASH_SESSION: [{ start: '09:30:00', end: '16:00:00' }] } }, date_overrides: {} };
const stats = { markets: [
  { symbol: 'NVDA', timestamp_ms: '1797000000000', mark_price: 110, oracle_price: 109.9, prev_day_mark_price: 100,
    open_interest: 5, day_volume_usd: 1000, current_funding_rate: 0.0001, annualized_funding_rate: 0.876 },
  { symbol: 'EURUSD', mark_price: 1.08, prev_day_mark_price: 0 },
  { symbol: 'BTC', mark_price: -1 },
  { symbol: 'UNLISTED', mark_price: 5 },
] };

function serve(statsBody: unknown) {
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith('/v1/view/exchange/markets')) return new Response(JSON.stringify(markets));
    if (url.endsWith('/calendars/us_equities_extended.json')) return new Response(JSON.stringify(calendar));
    if (url.endsWith('/v1/markets/stats/latest') && statsBody !== null) return new Response(JSON.stringify(statsBody));
    return new Response('down', { status: 503 });
  }) as typeof fetch;
}

test('perp catalogue carries leverage, fees, calendar and validated colors', async () => {
  serve(stats);
  const feed = await createMarketWorkspace(() => fridayCashSession).perps();
  const [nvda, eur, btc] = feed.entries;
  assert.deepEqual([nvda?.maxLeverage, nvda?.takerFeeBps, nvda?.makerFeeBps, nvda?.calendarId, nvda?.displayColor, nvda?.description],
    [20, 3.5, 0.5, 'us_equities_extended', '#76B900', 'GPU maker']);
  assert.deepEqual([nvda?.tags, eur?.tags, btc?.tags], [[], ['fx'], []]);
  assert.deepEqual([nvda?.maintenanceRatioBps, eur?.maintenanceRatioBps, btc?.maintenanceRatioBps], [5000, null, null]);
  assert.deepEqual([eur?.assetClass, eur?.maxLeverage, eur?.takerFeeBps, eur?.displayColor], ['fx', 100, 0.35, null]);
  assert.deepEqual([btc?.maxLeverage, btc?.takerFeeBps], [null, null]);
});

test('perp stats join the catalogue, compute daily change and attach the session', async () => {
  serve(stats);
  const feed = await createMarketWorkspace(() => fridayCashSession).perpStats();
  assert.equal(feed.complete, false);
  assert.deepEqual(feed.entries.map((row) => row.symbol), ['NVDA', 'EURUSD']);
  const [nvda, eur] = feed.entries;
  assert.deepEqual([nvda?.markPrice, nvda?.changeBps, nvda?.observedAtMs, nvda?.session.state, nvda?.fundingRateAnnualized],
    ['110', 1000, 1797000000000, 'regular', '0.876']);
  assert.deepEqual([eur?.changeBps, eur?.session.state, eur?.dayVolumeUsd], [null, 'open', null]);
});

test('perp stats fall back to venue pricing when the calendar is unreachable and fail without stats', async () => {
  serve(stats);
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) =>
    String(input).includes('/calendars/') ? new Response('down', { status: 503 }) : original(input)) as typeof fetch;
  const feed = await createMarketWorkspace(() => fridayCashSession).perpStats();
  assert.equal(feed.entries[0]?.session.state, 'unknown');
  serve(null);
  await assert.rejects(createMarketWorkspace(() => fridayCashSession).perpStats());
});
