export type MarketSessionState = 'regular' | 'pre-market' | 'after-hours' | 'overnight' | 'venue-priced' | 'open' | 'closed' | 'always-open' | 'unknown';

export interface MarketSession {
  readonly state: MarketSessionState;
  /** True when the venue tracks an external reference price; false when it prices internally or is shut. */
  readonly externalPrice: boolean;
  readonly label: string;
}

export interface SessionInterval {
  readonly start: string;
  readonly end: string;
}

export interface MarketCalendar {
  readonly id: string;
  readonly kind: string;
  readonly weeklySchedule: Readonly<Record<string, Readonly<Record<string, readonly SessionInterval[]>>>>;
  readonly dateOverrides: Readonly<Record<string, Readonly<Record<string, readonly SessionInterval[]>>>>;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const TIME = /^([01]\d|2[0-3]):([0-5]\d):([0-5]\d)$/;
const LABELS: Record<MarketSessionState, string> = {
  regular: 'Regular session',
  'pre-market': 'Pre-market',
  'after-hours': 'After hours',
  overnight: 'Overnight',
  'venue-priced': 'Closed, venue-priced',
  open: 'Open',
  closed: 'Closed',
  'always-open': 'Open 24/7',
  unknown: 'Session unknown',
};
const EQUITY_STATES: Record<string, MarketSessionState> = {
  CASH_SESSION: 'regular', PRE_MARKET: 'pre-market', POST_MARKET: 'after-hours', OVERNIGHT: 'overnight', INTERNAL: 'venue-priced',
};

function session(state: MarketSessionState): MarketSession {
  return { state, externalPrice: state !== 'venue-priced' && state !== 'closed' && state !== 'unknown', label: LABELS[state] };
}

function seconds(value: string): number | null {
  const match = TIME.exec(value);
  return match ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) : null;
}

function inInterval(interval: SessionInterval, second: number): boolean {
  const start = seconds(interval.start);
  const rawEnd = seconds(interval.end);
  if (start === null || rawEnd === null) return false;
  const end = rawEnd === 0 ? 86_400 : rawEnd;
  return second >= start && second < end;
}

/** New York wall-clock date, weekday and second of day for a UTC instant. */
export function newYorkClock(nowMs: number): { date: string; weekday: (typeof WEEKDAYS)[number]; second: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(nowMs));
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((entry) => entry.type === type)?.value ?? '';
  const weekday = WEEKDAYS.find((day) => day === part('weekday'));
  if (!weekday) throw new Error('Unrecognized weekday');
  return {
    date: `${part('year')}-${part('month')}-${part('day')}`,
    weekday,
    second: Number(part('hour')) * 3600 + Number(part('minute')) * 60 + Number(part('second')),
  };
}

function currentSegment(calendar: MarketCalendar, nowMs: number): string | null {
  const clock = newYorkClock(nowMs);
  const day = calendar.dateOverrides[clock.date] ?? calendar.weeklySchedule[clock.weekday] ?? {};
  for (const [name, intervals] of Object.entries(day)) {
    if (intervals.some((interval) => inInterval(interval, clock.second))) return name;
  }
  return null;
}

/**
 * The trading session for a market at an instant. Equity and commodity markets follow the venue's published
 * calendar; FX trades Sunday 17:00 to Friday 17:00 New York time; crypto never closes.
 */
export function marketSession(assetClass: string | null, calendar: MarketCalendar | null, nowMs: number): MarketSession {
  if (assetClass === 'crypto') return session('always-open');
  if (calendar) {
    const segment = currentSegment(calendar, nowMs);
    if (calendar.kind === 'equities') return session(segment === null ? 'venue-priced' : EQUITY_STATES[segment] ?? 'venue-priced');
    return session(segment === 'active_hours' ? 'open' : 'closed');
  }
  if (assetClass === 'fx') {
    const clock = newYorkClock(nowMs);
    const fivePm = 17 * 3600;
    const closed = clock.weekday === 'Sat' || (clock.weekday === 'Fri' && clock.second >= fivePm) || (clock.weekday === 'Sun' && clock.second < fivePm);
    return session(closed ? 'closed' : 'open');
  }
  return session('unknown');
}
