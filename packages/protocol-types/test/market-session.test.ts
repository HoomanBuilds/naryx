import assert from 'node:assert/strict';
import test from 'node:test';
import { marketSession, newYorkClock, type MarketCalendar } from '../src/index.js';

const equities: MarketCalendar = {
  id: 'us_equities_extended', kind: 'equities',
  weeklySchedule: {
    Fri: { OVERNIGHT: [{ start: '00:00:00', end: '04:00:00' }], PRE_MARKET: [{ start: '04:00:00', end: '09:30:00' }],
      CASH_SESSION: [{ start: '09:30:00', end: '16:00:00' }], POST_MARKET: [{ start: '16:00:00', end: '20:00:00' }],
      INTERNAL: [{ start: '20:00:00', end: '00:00:00' }] },
    Mon: { PRE_MARKET: [{ start: '04:00:00', end: '09:30:00' }], CASH_SESSION: [{ start: '09:30:00', end: '16:00:00' }] },
    Sat: { INTERNAL: [{ start: '00:00:00', end: '00:00:00' }] },
  },
  dateOverrides: { '2026-12-25': { INTERNAL: [{ start: '00:00:00', end: '00:00:00' }] } },
};
const commodities: MarketCalendar = {
  id: 'cme_commodities', kind: 'market',
  weeklySchedule: { Fri: { active_hours: [{ start: '00:00:00', end: '17:00:00' }], inactive_hours: [{ start: '17:00:00', end: '00:00:00' }] } },
  dateOverrides: {},
};

test('New York clock follows daylight saving time', () => {
  assert.deepEqual(newYorkClock(Date.parse('2026-12-11T15:00:00Z')), { date: '2026-12-11', weekday: 'Fri', second: 10 * 3600 });
  assert.deepEqual(newYorkClock(Date.parse('2026-07-13T13:00:00Z')), { date: '2026-07-13', weekday: 'Mon', second: 9 * 3600 });
});

test('equity sessions map calendar segments, midnight ends and date overrides', () => {
  assert.equal(marketSession('equities', equities, Date.parse('2026-12-11T15:00:00Z')).state, 'regular');
  assert.equal(marketSession('equities', equities, Date.parse('2026-12-11T14:29:59Z')).state, 'pre-market');
  assert.equal(marketSession('equities', equities, Date.parse('2026-07-13T13:00:00Z')).state, 'pre-market');
  assert.equal(marketSession('equities', equities, Date.parse('2026-12-11T21:30:00Z')).state, 'after-hours');
  const late = marketSession('equities', equities, Date.parse('2026-12-12T04:59:59Z'));
  assert.deepEqual(late, { state: 'venue-priced', externalPrice: false, label: 'Closed, venue-priced' });
  assert.equal(marketSession('equities', equities, Date.parse('2026-12-12T15:00:00Z')).state, 'venue-priced');
  assert.equal(marketSession('equities', equities, Date.parse('2026-12-25T15:00:00Z')).state, 'venue-priced');
});

test('commodity, FX and crypto sessions', () => {
  assert.equal(marketSession('commodities', commodities, Date.parse('2026-12-11T21:59:59Z')).state, 'open');
  assert.equal(marketSession('commodities', commodities, Date.parse('2026-12-11T22:00:00Z')).state, 'closed');
  assert.equal(marketSession('fx', null, Date.parse('2026-12-11T21:59:59Z')).state, 'open');
  assert.equal(marketSession('fx', null, Date.parse('2026-12-12T12:00:00Z')).state, 'closed');
  assert.equal(marketSession('fx', null, Date.parse('2026-12-13T21:59:59Z')).state, 'closed');
  assert.equal(marketSession('fx', null, Date.parse('2026-12-13T22:00:00Z')).state, 'open');
  assert.deepEqual(marketSession('crypto', null, 0), { state: 'always-open', externalPrice: true, label: 'Open 24/7' });
  assert.deepEqual(marketSession('equities', null, 0), { state: 'unknown', externalPrice: false, label: 'Session unknown' });
});
