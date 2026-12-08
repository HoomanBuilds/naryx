import type {
  WorkspaceDepthLevel,
  WorkspaceEquity,
  WorkspaceEvent,
  WorkspaceEventList,
  WorkspaceFeed,
  WorkspaceHeadline,
  WorkspaceOutcomeDepth,
  WorkspaceOutcomeMarket,
  WorkspaceOutcomeObservation,
} from '@naryx/protocol-types';

export const WORKSPACE_CATEGORIES = ['all', 'finance', 'economics', 'crypto', 'tech', 'sports', 'politics', 'culture'] as const;
type Category = typeof WORKSPACE_CATEGORIES[number];

const JUPITER = 'https://api.jup.ag/prediction/v1';
const BLS_CALENDAR = 'https://www.bls.gov/schedule/news_release/bls.ics';
const XSTOCKS = 'https://api.xstocks.fi/api/v2/public/assets';
const ET = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function array(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

function string(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function time(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value * 1_000 : typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function price(value: unknown): number | null {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^\d{1,7}$/.test(value))) return null;
  const micros = Number(value);
  return Number.isSafeInteger(micros) && micros >= 0 && micros <= 1_000_000 ? micros : null;
}

function dollarsToMicros(value: unknown): number | null {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^\d(?:\.\d{1,6})?$/.test(value))) return null;
  return price(Math.round(Number(value) * 1_000_000));
}

function outcome(value: unknown): WorkspaceOutcomeMarket | null {
  const row = record(value);
  const id = string(row.marketId);
  const title = string(row.title);
  if (id === null || title === null) return null;
  const prices = record(row.pricing);
  return {
    id, title, provider: string(row.provider) ?? 'Jupiter', status: string(row.status) ?? 'unknown',
    result: string(row.result), closeAtMs: time(row.closeTime), resolvedAtMs: time(row.resolveAt),
    rules: [string(row.rulesPrimary), string(row.rulesSecondary)].filter(Boolean).join('\n\n') || null,
    buyYesMicros: price(prices.buyYesPriceUsd), sellYesMicros: price(prices.sellYesPriceUsd),
    buyNoMicros: price(prices.buyNoPriceUsd), sellNoMicros: price(prices.sellNoPriceUsd),
  };
}

function event(value: unknown): WorkspaceEvent | null {
  const row = record(value);
  const metadata = record(row.metadata);
  const id = string(row.eventId);
  const title = string(metadata.title);
  if (id === null || title === null) return null;
  const slug = string(metadata.slug);
  return {
    id, title, category: string(row.category) ?? 'other', source: 'Jupiter Prediction',
    sourceUrl: id.startsWith('POLY-') && slug !== null
      ? `https://polymarket.com/event/${encodeURIComponent(slug)}` : 'https://jup.ag/prediction',
    releaseAtMs: null, closeAtMs: time(metadata.closeTime),
    tags: array(row.tags).flatMap((tag) => string(tag) ?? []).slice(0, 24),
    markets: array(row.markets).flatMap((market) => outcome(market) ?? []),
  };
}

function easternTime(icalDate: string): number | null {
  const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/.exec(icalDate);
  if (!match) return null;
  const [, year, month, day, hour, minute, second] = match.map(Number);
  const wall = Date.UTC(year!, month! - 1, day!, hour!, minute!, second!);
  let candidate = wall;
  for (let i = 0; i < 2; i += 1) {
    const parts = Object.fromEntries(ET.formatToParts(candidate).map((part) => [part.type, Number(part.value)]));
    candidate += wall - Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour!, parts.minute!, parts.second!);
  }
  return candidate;
}

function calendar(text: string, now: number): readonly WorkspaceEvent[] {
  if (!text.startsWith('BEGIN:VCALENDAR')) throw new Error('BLS calendar unavailable');
  return text.replace(/\r?\n[ \t]/g, '').split('BEGIN:VEVENT').slice(1).flatMap((item) => {
    const id = /^UID:([a-zA-Z0-9-]+)\r?$/m.exec(item)?.[1];
    const title = /^SUMMARY:([^\r\n]+)\r?$/m.exec(item)?.[1]?.replaceAll('\\,', ',');
    const start = /^DTSTART;TZID=US-Eastern:(\d{8}T\d{6})\r?$/m.exec(item)?.[1];
    const releaseAtMs = start === undefined ? null : easternTime(start);
    if (!id || !title || releaseAtMs === null || releaseAtMs < now - 7 * 86_400_000) return [];
    return [{
      id: `bls-${id}`, title, category: 'economics', source: 'Bureau of Labor Statistics',
      sourceUrl: title.includes('Consumer Price Index')
        ? 'https://www.bls.gov/schedule/news_release/cpi.htm' : 'https://www.bls.gov/schedule/',
      releaseAtMs, closeAtMs: null, tags: ['release'], markets: [],
    }];
  }).sort((a, b) => a.releaseAtMs - b.releaseAtMs).slice(0, 35);
}

function depthSide(value: unknown): WorkspaceDepthLevel[] {
  return array(value).flatMap((entry) => {
    if (!Array.isArray(entry)) return [];
    const priceMicros = dollarsToMicros(entry[0]);
    const size = typeof entry[1] === 'number' || typeof entry[1] === 'string' ? Number(entry[1]) : NaN;
    return priceMicros === null || !Number.isFinite(size) || size <= 0 ? [] : [{ priceMicros, contracts: String(entry[1]) }];
  }).sort((a, b) => b.priceMicros - a.priceMicros).slice(0, 15);
}

function equity(value: unknown): WorkspaceEquity | null {
  const row = record(value);
  const symbol = string(row.symbol);
  const name = string(row.name);
  const underlyingSymbol = string(row.underlyingSymbol);
  if (!symbol || !name || !underlyingSymbol) return null;
  const trading = record(row.trading);
  const deployments = array(row.deployments).flatMap((entry) => {
    const data = record(entry);
    const network = string(data.network);
    const address = string(data.address);
    return network && address ? [{ network, address }] : [];
  });
  return { symbol, name, underlyingSymbol, issuerHalted: row.isTradingHalted === true || trading.isTradingHalted === true,
    issuerSession: string(trading.currentPeriod), deployments };
}

export function createMarketWorkspace(clock: () => number) {
  const cache = new Map<string, { expiresAt: number; response: Promise<{ observedAtMs: number; body: string }> }>();
  const apiKey = process.env.NARYX_JUPITER_DATA_API_KEY?.trim();
  const newsKey = process.env.NARYX_BENZINGA_NEWS_API_KEY?.trim();

  function fetchRead(url: string, ttlMs: number) {
    const before = clock();
    const cached = cache.get(url);
    if (cached && cached.expiresAt > before) return cached.response;
    const headers: Record<string, string> = { Accept: 'application/json, text/calendar' };
    if (url.startsWith(`${JUPITER}/`) && apiKey) headers['x-api-key'] = apiKey;
    const response = fetch(url, { headers, signal: AbortSignal.timeout(6_000), redirect: 'error' }).then(async (res) => {
      if (!res.ok) throw new Error('Market data source unavailable');
      return { observedAtMs: clock(), body: await res.text() };
    }).catch((error: unknown) => {
      if (cache.get(url)?.response === response) cache.delete(url);
      throw error;
    });
    cache.delete(url);
    if (cache.size >= 150) {
      const first = cache.keys().next().value;
      if (first !== undefined) cache.delete(first);
    }
    cache.set(url, { expiresAt: before + ttlMs, response });
    return response;
  }

  async function predictions(category: Category, query: string): Promise<WorkspaceFeed<WorkspaceEvent>> {
    const params = new URLSearchParams({ category, includeMarkets: 'true', start: '0', end: '25' });
    const data = await fetchRead(query === '' ? `${JUPITER}/events?${params}`
      : `${JUPITER}/events/search?${new URLSearchParams({ query, includeMarkets: 'true', limit: '25' })}`, 25_000);
    const rows = record(JSON.parse(data.body)).data;
    if (!Array.isArray(rows)) throw new Error('Prediction events unavailable');
    const entries = rows.flatMap((row) => event(row) ?? []).filter((row) => category === 'all' || row.category === category);
    return { source: 'Jupiter Prediction', observedAtMs: data.observedAtMs, entries };
  }

  async function releases(): Promise<WorkspaceFeed<WorkspaceEvent>> {
    const data = await fetchRead(BLS_CALENDAR, 10 * 60_000);
    return { source: 'Bureau of Labor Statistics', observedAtMs: data.observedAtMs, entries: calendar(data.body, clock()) };
  }

  return {
    async events(category: Category, query: string): Promise<WorkspaceEventList> {
      const [predictionFeed, calendarFeed] = await Promise.allSettled([predictions(category, query), releases()]);
      return {
        predictions: predictionFeed.status === 'fulfilled' ? predictionFeed.value : null,
        calendar: calendarFeed.status === 'fulfilled' ? calendarFeed.value : null,
      };
    },
    async market(id: string): Promise<{ market: WorkspaceOutcomeMarket | null; depth: WorkspaceOutcomeDepth | null; historyToken: string | null }> {
      const safeId = encodeURIComponent(id);
      const [details, book] = await Promise.allSettled([
        fetchRead(`${JUPITER}/markets/${safeId}`, 10_000), fetchRead(`${JUPITER}/orderbook/${safeId}`, 10_000),
      ]);
      const detail = details.status === 'fulfilled' ? record(JSON.parse(details.value.body)) : {};
      const data = book.status === 'fulfilled' ? record(JSON.parse(book.value.body)) : null;
      const rawIds = detail.clobTokenIds;
      const yesIndex = array(detail.outcomes).findIndex((item) => typeof item === 'string' && item.toLowerCase() === 'yes');
      const yesToken = yesIndex < 0 ? null : string(array(rawIds)[yesIndex]);
      return {
        market: outcome(detail),
        depth: data !== null && book.status === 'fulfilled' && Array.isArray(data.yes_dollars) && Array.isArray(data.no_dollars)
          ? { observedAtMs: book.value.observedAtMs, yes: depthSide(data.yes_dollars), no: depthSide(data.no_dollars) } : null,
        historyToken: detail.provider === 'polymarket' && yesToken !== null && /^\d{1,78}$/.test(yesToken) ? yesToken : null,
      };
    },
    async history(token: string): Promise<WorkspaceFeed<WorkspaceOutcomeObservation>> {
      const params = new URLSearchParams({ market: token, interval: '1w', fidelity: '60' });
      const data = await fetchRead(`https://clob.polymarket.com/prices-history?${params}`, 60_000);
      const history = record(JSON.parse(data.body)).history;
      if (!Array.isArray(history)) throw new Error('Odds history unavailable');
      const entries = history.flatMap((entry) => {
        const row = record(entry);
        const atMs = time(row.t);
        const yesPriceMicros = dollarsToMicros(row.p);
        return atMs === null || yesPriceMicros === null ? [] : [{ atMs, yesPriceMicros }];
      }).sort((a, b) => a.atMs - b.atMs);
      return { source: 'Polymarket', observedAtMs: data.observedAtMs, entries };
    },
    async equities(): Promise<WorkspaceFeed<WorkspaceEquity>> {
      const data = await fetchRead(XSTOCKS, 60_000);
      const payload: unknown = JSON.parse(data.body);
      const rows = Array.isArray(payload) ? payload : record(payload).assets ?? record(payload).data;
      if (!Array.isArray(rows)) throw new Error('Equity catalogue unavailable');
      return { source: 'xStocks', observedAtMs: data.observedAtMs, entries: rows.flatMap((row) => equity(row) ?? []) };
    },
    async news(symbol: string): Promise<WorkspaceFeed<WorkspaceHeadline> | null> {
      if (!newsKey) return null;
      const params = new URLSearchParams({ token: newsKey, tickers: symbol, pageSize: '15', displayOutput: 'headline' });
      const data = await fetchRead(`https://api.benzinga.com/api/v2/news?${params}`, 60_000);
      const payload: unknown = JSON.parse(data.body);
      if (!Array.isArray(payload)) throw new Error('Headlines unavailable');
      const seen = new Set<string>();
      const entries = payload.flatMap((entry: unknown) => {
        const row = record(entry);
        const title = string(row.title);
        const url = string(row.url);
        if (!title || !url || !/^https:\/\/[^\s]+$/.test(url) || seen.has(url)) return [];
        seen.add(url);
        return [{ title, url, publishedAtMs: time(row.created), source: 'Benzinga' }];
      });
      return { source: 'Benzinga', observedAtMs: data.observedAtMs, entries };
    },
  };
}
