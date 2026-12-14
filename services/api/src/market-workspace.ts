import { COINGECKO_DEMO, COINGECKO_PRO, createSolanaLiquidity } from './solana-liquidity.js';
import type {
  WorkspaceDepthLevel,
  WorkspaceEquity,
  WorkspaceEquityQuote,
  WorkspaceLogo,
  WorkspacePerpStats,
  WorkspaceEvent,
  WorkspaceEventList,
  WorkspaceFeed,
  WorkspaceFundingMarket,
  WorkspaceHeadline,
  WorkspaceOption,
  WorkspaceOptionUnderlying,
  WorkspaceOptionTicker,
  WorkspaceOutcomeDepth,
  WorkspaceOutcomeMarket,
  WorkspaceOutcomeObservation,
  WorkspacePerp,
  WorkspacePerpCandle,
  WorkspacePerpContext,
} from '@naryx/protocol-types';
import { marketSession, type MarketCalendar, type MarketSession, type SessionInterval } from '@naryx/protocol-types';
import { memoryEventBookHistory, type EventBookHistory } from './event-book-history.js';

export const WORKSPACE_CATEGORIES = ['all', 'finance', 'economics', 'crypto', 'tech', 'sports', 'politics', 'culture'] as const;
type Category = typeof WORKSPACE_CATEGORIES[number];

const JUPITER = 'https://api.jup.ag/prediction/v1';
const JUPITER_API = 'https://api.jup.ag/';
const SOLANA_USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const BLS_CALENDAR = 'https://www.bls.gov/schedule/news_release/bls.ics';
const FED_CALENDAR = 'https://www.federalreserve.gov/newsevents';
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'] as const;
const FED_EVENT_NAMES = new Map([
  ['FOMC Meeting', ['statement', 'FOMC rate decision']], ['FOMC Press Conference', ['press-conference', 'FOMC press conference']],
  ['FOMC Minutes', ['minutes', 'FOMC meeting minutes']],
]);
const OFFICIAL_NEWS = [
  { source: 'Federal Reserve', url: 'https://www.federalreserve.gov/feeds/press_monetary.xml' },
  { source: 'Bureau of Labor Statistics', url: 'https://www.bls.gov/feed/cpi.rss', releaseSeries: 'cpi' },
  { source: 'Bureau of Labor Statistics', url: 'https://www.bls.gov/feed/empsit.rss', releaseSeries: 'employment' },
] as const;
const XSTOCKS = 'https://api.xstocks.fi/api/v2/public/assets';
const BASE_TOKENIZED_STOCKS = 'https://api.coinbase.com/v1/tokenized-stocks';
const BASE_TOKENIZED_STOCKS_MAX_PAGES = 10;
const XSTOCKS_CATALOGUE_PAGES = 24;
const XSTOCKS_PAGE_CONCURRENCY = 4;
const PHOENIX = 'https://perp-api.phoenix.trade';
const PHOENIX_CALENDARS = 'https://phoenixcdn.trade/calendars';
const BOROS = 'https://api-boros.pendle.finance/apis/v1/markets';
const DERIVE = 'https://api.derive.xyz/v3/public/';
const DERIVE_TESTNET = 'https://testnet.api.derive.xyz/v3/public/';
const ONDO_METADATA = 'https://api.gm.ondo.finance/v1/assets/all/metadata';
const SEC_TICKERS = 'https://www.sec.gov/files/company_tickers.json';
const SEC_SUBMISSIONS = 'https://data.sec.gov/submissions/CIK';
const SEC_FORMS = new Map([
  ['8-K', 'Current report'], ['6-K', 'Foreign issuer report'], ['10-Q', 'Quarterly report'], ['10-K', 'Annual report'],
  ['20-F', 'Foreign issuer annual report'], ['40-F', 'Canadian issuer annual report'],
]);
const HOUR_MS = 3_600_000;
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

const LOGO_HOSTS = new Set(['phoenixcdn.trade', 'metadata.coinbase.com', 'xstocks-metadata.backed.fi']);

function logoUrl(value: unknown): string | null {
  const text = string(value);
  if (!text || text.length > 512) return null;
  try {
    const url = new URL(text);
    return url.protocol === 'https:' && LOGO_HOSTS.has(url.hostname) && !url.username && !url.password ? url.toString() : null;
  } catch { return null; }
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

function rssText(value: string): string {
  const text = value.trim().replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/, '$1');
  const entities: Record<string, string> = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' };
  return text.replace(/&(amp|quot|apos|lt|gt|#\d{1,7}|#x[0-9a-fA-F]{1,6});/g, (original, entity: string) => {
    if (!entity.startsWith('#')) return entities[entity] ?? original;
    const code = entity[1] === 'x' ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : original;
  });
}

function fedCalendar(html: string, year: number, month: number, sourceUrl: string): WorkspaceEvent[] {
  const section = /<h4\b[^>]*>\s*FOMC Meetings\s*<\/h4>([\s\S]*?)(?=<h4\b|$)/i.exec(html)?.[1];
  if (!section) return [];
  const field = (row: string, column: number) => {
    const text = new RegExp(`<div class="col-xs-${column}">\\s*<p>([\\s\\S]*?)<\\/p>`, 'i').exec(row)?.[1];
    return text ? rssText(text.replace(/<[^>]+>/g, '')).trim() : '';
  };
  return section.split(/<div class="panel-body">/i).slice(1).flatMap((row) => {
    const event = FED_EVENT_NAMES.get(field(row, 7));
    const time = /^(1[0-2]|[1-9]):([0-5]\d)\s+([ap])\.m\.$/i.exec(field(row, 2));
    const day = field(row, 3);
    if (!event || !time || !/^\d{1,2}$/.test(day) || Number(day) <= 0 || Number(day) > new Date(Date.UTC(year, month, 0)).getUTCDate()) return [];
    const date = `${year}${String(month).padStart(2, '0')}${day.padStart(2, '0')}`;
    const hour = Number(time[1]) % 12 + (time[3]?.toLowerCase() === 'p' ? 12 : 0);
    const releaseAtMs = easternTime(`${date}T${String(hour).padStart(2, '0')}${time[2]}00`);
    if (releaseAtMs === null) return [];
    return [{ id: `fed-fomc-${date}-${event[0]}`, title: event[1]!, category: 'economics', source: 'Federal Reserve',
      sourceUrl, releaseAtMs, closeAtMs: null, tags: ['release', 'FOMC', 'rates'], markets: [] }];
  });
}

function officialNews(text: string, feed: typeof OFFICIAL_NEWS[number], now: number): WorkspaceHeadline[] {
  const atom = /<feed(?:\s|>)/i.test(text);
  if (text.length > 2_000_000 || (!atom && (!/<rss(?:\s|>)/i.test(text) || !/<channel(?:\s|>)/i.test(text)))) throw new Error('Invalid official news feed');
  const feedHost = new URL(feed.url).hostname;
  const entries: WorkspaceHeadline[] = [];
  const markup = atom ? /<entry(?:\s[^>]*)?>([\s\S]*?)<\/entry>/gi : /<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi;
  for (const match of text.matchAll(markup)) {
    const item = match[1]!;
    const field = (tag: 'title' | 'link' | 'pubDate' | 'published') => rssText(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i').exec(item)?.[1] ?? '');
    const title = field('title');
    const publishedAtMs = time(field(atom ? 'published' : 'pubDate'));
    const linkValue = atom ? rssText(/<link\s+[^>]*?href=(?:"([^"]+)"|'([^']+)')/i.exec(item)?.slice(1).find(Boolean) ?? '') : field('link');
    if (!title || title.length > 500 || publishedAtMs === null || publishedAtMs > now) continue;
    try {
      const link = new URL(linkValue, feed.url);
      if (!linkValue || link.hostname !== feedHost || !['http:', 'https:'].includes(link.protocol) || link.username || link.password) continue;
      link.protocol = 'https:';
      entries.push({ title, url: link.href, publishedAtMs, source: feed.source,
        ...('releaseSeries' in feed ? { releaseSeries: feed.releaseSeries } : {}) });
    } catch { continue; }
    if (entries.length === 30) break;
  }
  return entries;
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
    issuerSession: string(trading.currentPeriod), classification: string(row.assetClass),
    iconUrl: logoUrl(row.logo), deployments };
}

function ondoAsset(value: unknown): WorkspaceEquity | null {
  const row = record(value);
  const symbol = string(row.symbol);
  const underlyingSymbol = string(row.ticker);
  const name = string(row.displayName) ?? string(row.underlyingName);
  if (!symbol || !underlyingSymbol || !name) return null;
  const tags = record(row.tags);
  const deployments = array(row.addresses).flatMap((entry) => {
    const address = record(entry);
    const network = string(address.networkChainId);
    const id = string(address.address);
    return network && id && /^(?:0x[a-fA-F0-9]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$/.test(id) ? [{ network, address: id }] : [];
  });
  return { symbol, underlyingSymbol, name, issuerHalted: null, issuerSession: null,
    classification: string(tags.instrumentType) ?? string(tags.assetClass), iconUrl: null, deployments };
}

function finiteNumberString(value: unknown): string | null {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : null;
}

function baseCoinbaseStock(value: unknown): WorkspaceEquity | null {
  const row = record(value);
  const symbol = string(row.symbol);
  const name = string(row.name);
  const address = string(row.contract_address);
  const decimals = row.decimals;
  if (!symbol || symbol.length > 32 || !name || name.length > 200 || !address || !/^0x[a-fA-F0-9]{40}$/.test(address)
    || typeof decimals !== 'number' || !Number.isSafeInteger(decimals) || decimals < 0 || decimals > 255) return null;
  const pausedFeatures = array(row.paused_features).flatMap((entry) => typeof entry === 'number' && Number.isSafeInteger(entry) ? [entry] : []);
  return {
    symbol, name,
    underlyingSymbol: symbol.length > 1 && symbol.endsWith('c') ? symbol.slice(0, -1) : symbol,
    issuerHalted: pausedFeatures.length > 0,
    issuerSession: null,
    classification: 'Tokenized stock (B20)',
    deployments: [{ network: 'Base', address }],
    description: string(row.description),
    multiplier: finiteNumberString(row.multiplier),
    totalSupply: finiteNumberString(row.total_supply),
    iconUrl: logoUrl(row.icon_url),
    isin: string(row.isin),
    adgmIsin: string(row.adgm_isin),
    pausedFeatures,
    navPrice: finiteNumberString(row.nav_price),
    navPriceUpdatedAtMs: time(row.nav_price_updated_at),
    firstMintDateMs: time(row.first_mint_date),
  };
}

function perp(value: unknown): WorkspacePerp | null {
  const row = record(value);
  const metadata = record(row.metadata);
  const symbol = string(row.symbol);
  const marketAccount = string(row.marketPubkey);
  if (!symbol || !marketAccount) return null;
  const earnings = array(metadata.earningsDatesV2).flatMap((value) => {
    const item = record(value);
    const date = string(item.date);
    const session: WorkspacePerp['earnings'][number]['session'] = item.time === 'amc' || item.time === 'bmo' ? item.time : null;
    return date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? [{ date, session }] : [];
  });
  const classifications = array(metadata.classifications).flatMap((entry) => typeof entry === 'string' ? [entry] : []);
  const leverage = array(row.leverageTiers).flatMap((tier) => {
    const value = record(tier).maxLeverage;
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? [value] : [];
  });
  const feeBps = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value < 1
    ? Math.round(value * 1_000_000) / 100 : null;
  const color = string(metadata.displayColor);
  const rawMaintenance = record(row.riskFactors).maintenanceBps;
  const maintenance = typeof rawMaintenance === 'number' && Number.isSafeInteger(rawMaintenance) && rawMaintenance > 0 && rawMaintenance < 10_000
    ? rawMaintenance : null;
  return { symbol, marketAccount, name: string(row.displayName) ?? string(metadata.name) ?? symbol,
    venueStatus: string(row.marketStatus) ?? 'unknown',
    assetClass: string(metadata.assetClass) ?? (classifications.includes('fx') ? 'fx' : null), earnings,
    iconUrl: logoUrl(metadata.logoUri), maxLeverage: leverage.length ? Math.max(...leverage) : null,
    takerFeeBps: feeBps(row.takerFee), makerFeeBps: feeBps(row.makerFee), isolatedOnly: row.isolatedOnly === true,
    calendarId: string(record(metadata.calendar).id), displayColor: color && /^#[0-9A-Fa-f]{6}$/.test(color) ? color : null,
    description: string(metadata.description)?.slice(0, 600) ?? null,
    tags: classifications.filter((tag) => /^[a-z0-9_-]{1,24}$/.test(tag)).slice(0, 8), maintenanceRatioBps: maintenance };
}

function finiteString(value: unknown): string | null {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : null;
}

function perpStats(value: unknown, observedAtMs: number, session: MarketSession): WorkspacePerpStats | null {
  const row = record(value);
  const symbol = string(row.symbol);
  const mark = row.mark_price;
  if (!symbol || typeof mark !== 'number' || !Number.isFinite(mark) || mark <= 0) return null;
  const previous = row.prev_day_mark_price;
  const changeBps = typeof previous === 'number' && Number.isFinite(previous) && previous > 0
    ? Math.round((mark - previous) / previous * 10_000) : null;
  const timestamp = typeof row.timestamp_ms === 'string' && /^\d{1,16}$/.test(row.timestamp_ms) ? Number(row.timestamp_ms) : observedAtMs;
  return { symbol, markPrice: String(mark), oraclePrice: finiteString(row.oracle_price), prevDayMarkPrice: finiteString(previous), changeBps,
    openInterestBase: finiteString(row.open_interest), dayVolumeUsd: finiteString(row.day_volume_usd),
    fundingRateHourly: finiteString(row.current_funding_rate), fundingRateAnnualized: finiteString(row.annualized_funding_rate),
    observedAtMs: timestamp, session };
}

function calendarIntervals(value: unknown): Record<string, readonly SessionInterval[]> {
  const day = record(value);
  return Object.fromEntries(Object.entries(day).map(([name, intervals]) => [name, array(intervals).flatMap((interval) => {
    const start = string(record(interval).start);
    const end = string(record(interval).end);
    return start && end ? [{ start, end }] : [];
  })]));
}

function marketCalendar(value: unknown): MarketCalendar | null {
  const row = record(value);
  const id = string(row.id);
  const kind = string(row.kind);
  if (!id || !kind) return null;
  const days = (input: unknown) => Object.fromEntries(Object.entries(record(input)).slice(0, 800).map(([key, day]) => [key, calendarIntervals(day)]));
  return { id, kind, weeklySchedule: days(row.weekly_schedule), dateOverrides: days(row.date_overrides) };
}

function fundingMarket(value: unknown, now: number): WorkspaceFundingMarket | null {
  const row = record(value);
  const immutable = record(row.imData);
  const config = record(row.extConfig);
  const metadata = record(row.metadata);
  const data = record(row.data);
  const id = row.marketId;
  const address = string(row.address);
  const name = string(immutable.name);
  const symbol = string(immutable.symbol);
  const maturityAtMs = time(immutable.maturity);
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 0 || !address || !/^0x[a-fA-F0-9]{40}$/.test(address)
    || !name || !symbol || maturityAtMs === null || maturityAtMs <= now) return null;
  const decimal = (rate: unknown) => typeof rate === 'number' && Number.isFinite(rate) ? String(rate) : decimalText(rate);
  const seconds = config.paymentPeriod;
  return { id, address, name, symbol, maturityAtMs, underlying: string(metadata.underlyingSymbol), fundingSource: string(metadata.fundingRateSymbol),
    spread: metadata.isSpreadMarket === true, settlementSeconds: typeof seconds === 'number' && Number.isSafeInteger(seconds) && seconds > 0 ? seconds : null,
    nextSettlementAtMs: time(data.nextSettlementTime), markApr: decimal(data.markApr), midApr: decimal(data.midApr), floatingApr: decimal(data.floatingApr) };
}

function decimalText(value: unknown): string | null {
  return typeof value === 'string' && /^-?(?:0|[1-9]\d{0,17})(?:\.\d{1,24})?$/.test(value) ? value : null;
}

function positiveDecimal(value: unknown): string | null {
  const text = decimalText(value);
  return text !== null && !text.startsWith('-') && /[1-9]/.test(text) ? text : null;
}

type ListedOption = WorkspaceOption & { sizeIncrement: string | null; maximumAmount: string | null };

function option(value: unknown, now: number): ListedOption | null {
  const row = record(value);
  const details = record(row.option_details);
  const id = string(row.instrument_name);
  const underlying = string(row.base_currency);
  const quoteAsset = string(row.quote_currency);
  const strike = positiveDecimal(details.strike);
  const expiresAtMs = time(details.expiry);
  const type = string(details.option_type)?.toLowerCase();
  if (row.instrument_type !== 'option' || !id || !/^[A-Za-z0-9_.:-]{1,80}$/.test(id) || !underlying || !quoteAsset
    || strike === null || expiresAtMs === null || expiresAtMs <= now) return null;
  const kind = type === 'p' || type === 'put' ? 'put' : type === 'c' || type === 'call' ? 'call' : null;
  return kind === null ? null : { id, underlying, quoteAsset, kind, strike, expiresAtMs, minimumAmount: positiveDecimal(row.minimum_amount),
    maximumAmount: positiveDecimal(row.maximum_amount), sizeIncrement: positiveDecimal(row.amount_step), active: row.is_active === true };
}

function bookSide(value: unknown, descending: boolean): (readonly [string, string])[] {
  return array(value).flatMap((row) => {
    if (!Array.isArray(row)) return [];
    const [price, size] = row;
    return typeof price === 'number' && price > 0 && Number.isFinite(price) && typeof size === 'number' && size > 0 && Number.isFinite(size)
      ? [[price, size] as const] : [];
  }).sort((a, b) => descending ? b[0] - a[0] : a[0] - b[0]).slice(0, 12).map(([price, size]) => [String(price), String(size)] as const);
}

function candle(value: unknown): WorkspacePerpCandle | null {
  const row = record(value);
  const { time, open, high, low, close } = row;
  if (row.isFinal !== true || typeof time !== 'number' || !Number.isSafeInteger(time) || time <= 0
    || typeof open !== 'number' || typeof high !== 'number' || typeof low !== 'number' || typeof close !== 'number'
    || ![open, high, low, close].every((entry) => Number.isFinite(entry) && entry > 0)
    || low > Math.min(open, close) || high < Math.max(open, close)) return null;
  return { startsAtMs: time, closesAtMs: time + HOUR_MS, open: String(open), high: String(high), low: String(low), close: String(close),
    source: string(row.externalSource) ?? 'Phoenix' };
}

export function createMarketWorkspace(clock: () => number, retainedBooks: EventBookHistory = memoryEventBookHistory()) {
  const cache = new Map<string, { expiresAt: number; response: Promise<{ observedAtMs: number; body: string }> }>();
  const apiKey = process.env.NARYX_JUPITER_DATA_API_KEY?.trim();
  const newsKey = process.env.NARYX_BENZINGA_NEWS_API_KEY?.trim();
  const ondoKey = process.env.NARYX_ONDO_DATA_API_KEY?.trim();
  const geckoKey = process.env.COINGECKO_API_KEY?.trim();
  const geckoDemo = process.env.NARYX_COINGECKO_PLAN?.trim() === 'demo';
  const geckoOrigin = geckoDemo ? COINGECKO_DEMO : COINGECKO_PRO;
  const secAgent = process.env.NARYX_SEC_USER_AGENT?.trim() || 'Naryx (https://naryx.xyz/)';
  let secRequests: number[] = [];

  function fetchRead(url: string, ttlMs: number, body?: string) {
    const key = body === undefined ? url : `${url}\n${body}`;
    const before = clock();
    const cached = cache.get(key);
    if (cached && cached.expiresAt > before) return cached.response;
    const headers: Record<string, string> = { Accept: 'application/json, text/calendar, application/rss+xml, application/xml, text/html' };
    const sec = url === SEC_TICKERS || url.startsWith(SEC_SUBMISSIONS);
    if (sec) {
      secRequests = secRequests.filter((startedAt) => before - startedAt < 1_000);
      if (secRequests.length >= 5) throw new Error('SEC request capacity reached');
      secRequests.push(before);
      headers['User-Agent'] = secAgent;
    }
    if (url.startsWith(JUPITER_API) && apiKey) headers['x-api-key'] = apiKey;
    if (url.startsWith(DERIVE) || url.startsWith(DERIVE_TESTNET)) headers['User-Agent'] = 'Naryx/0.1';
    if (url === ONDO_METADATA && ondoKey) headers['x-api-key'] = ondoKey;
    if (geckoKey && url.startsWith(geckoOrigin)) headers[geckoDemo ? 'x-cg-demo-api-key' : 'x-cg-pro-api-key'] = geckoKey;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = fetch(url, { headers, ...(body === undefined ? {} : { method: 'POST', body }), signal: AbortSignal.timeout(sec ? 4_000 : 6_000), redirect: 'error' }).then(async (res) => {
      if (!res.ok) throw new Error('Market data source unavailable');
      return { observedAtMs: clock(), body: await res.text() };
    }).catch((error: unknown) => {
      if (cache.get(key)?.response === response) cache.delete(key);
      throw error;
    });
    cache.delete(key);
    if (cache.size >= 150) {
      const first = cache.keys().next().value;
      if (first !== undefined) cache.delete(first);
    }
    cache.set(key, { expiresAt: before + ttlMs, response });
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

  async function fedMonth(year: number, month: number): Promise<WorkspaceFeed<WorkspaceEvent>> {
    const sourceUrl = `${FED_CALENDAR}/${year}-${MONTHS[month - 1]}.htm`;
    const data = await fetchRead(sourceUrl, 60 * 60_000);
    return { source: 'Federal Reserve', observedAtMs: data.observedAtMs, entries: fedCalendar(data.body, year, month, sourceUrl) };
  }

  async function releaseCalendar(): Promise<WorkspaceFeed<WorkspaceEvent>> {
    const now = clock();
    const parts = Object.fromEntries(ET.formatToParts(now).map((part) => [part.type, Number(part.value)]));
    const year = parts.year!;
    const month = parts.month!;
    const results = await Promise.allSettled([releases(), fedMonth(year, month), fedMonth(month === 12 ? year + 1 : year, month === 12 ? 1 : month + 1)]);
    const feeds = results.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
    if (!feeds.length) throw new Error('Official release calendars are unavailable');
    const entries = new Map(feeds.flatMap((feed) => feed.entries.map((row) => [row.id, row] as const)));
    return { source: [...new Set(feeds.map((feed) => feed.source))].join(' / '), observedAtMs: Math.min(...feeds.map((feed) => feed.observedAtMs)),
      entries: [...entries.values()].filter((row) => (row.releaseAtMs ?? 0) >= now - 7 * 86_400_000)
        .sort((a, b) => (a.releaseAtMs ?? 0) - (b.releaseAtMs ?? 0)) };
  }

  async function perps(): Promise<WorkspaceFeed<WorkspacePerp>> {
    const data = await fetchRead(`${PHOENIX}/v1/view/exchange/markets`, 60_000);
    const payload: unknown = JSON.parse(data.body);
    if (!Array.isArray(payload)) throw new Error('Phoenix catalogue unavailable');
    return { source: 'Phoenix', observedAtMs: data.observedAtMs, entries: payload.flatMap((row) => perp(row) ?? []) };
  }

  async function equities(): Promise<WorkspaceFeed<WorkspaceEquity> & { complete: boolean }> {
    async function loadPage(page: number) {
      const data = await fetchRead(page === 0 ? XSTOCKS : `${XSTOCKS}?page=${page}`, 300_000);
      const payload = record(JSON.parse(data.body));
      const paging = record(payload.page);
      if (!Array.isArray(payload.nodes) || paging.currentPage !== page || typeof paging.hasNextPage !== 'boolean') {
        throw new Error('Equity catalogue page unavailable');
      }
      return { assets: payload.nodes.flatMap((row) => equity(row) ?? []), more: paging.hasNextPage, observedAtMs: data.observedAtMs };
    }

    const first = await loadPage(0);
    const assets = new Map(first.assets.map((asset) => [asset.symbol, asset]));
    let observedAtMs = first.observedAtMs;
    let complete = !first.more;
    let missingPage = false;
    for (let offset = 1; first.more && offset < XSTOCKS_CATALOGUE_PAGES; offset += XSTOCKS_PAGE_CONCURRENCY) {
      const length = Math.min(XSTOCKS_PAGE_CONCURRENCY, XSTOCKS_CATALOGUE_PAGES - offset);
      const rest = await Promise.allSettled(Array.from({ length }, (_, index) => loadPage(offset + index)));
      let ended = false;
      for (const page of rest) {
        if (page.status === 'rejected') { missingPage = true; continue; }
        observedAtMs = Math.min(observedAtMs, page.value.observedAtMs);
        for (const asset of page.value.assets) assets.set(asset.symbol, asset);
        if (!page.value.more) { complete = !missingPage; ended = true; break; }
      }
      if (ended) break;
    }
    return { source: 'xStocks', observedAtMs, entries: [...assets.values()], complete };
  }

  async function baseStocks(): Promise<WorkspaceFeed<WorkspaceEquity> & { complete: boolean }> {
    const assets = new Map<string, WorkspaceEquity>();
    let observedAtMs = Number.POSITIVE_INFINITY;
    let pageToken: string | null = null;
    let complete = false;
    for (let page = 0; page < BASE_TOKENIZED_STOCKS_MAX_PAGES; page += 1) {
      const query = new URLSearchParams({ page_size: '500' });
      if (pageToken !== null) query.set('page_token', pageToken);
      const data = await fetchRead(`${BASE_TOKENIZED_STOCKS}?${query.toString()}`, 120_000);
      observedAtMs = Math.min(observedAtMs, data.observedAtMs);
      const payload = record(JSON.parse(data.body));
      if (!Array.isArray(payload.tokens)) throw new Error('Base tokenized stocks unavailable');
      for (const row of payload.tokens) {
        const asset = baseCoinbaseStock(row);
        if (asset) assets.set(asset.deployments[0]?.address.toLowerCase() ?? asset.symbol, asset);
      }
      const next = string(payload.next_page_token);
      if (next === null) { complete = true; break; }
      if (next === pageToken) throw new Error('Base tokenized stocks pagination did not advance');
      pageToken = next;
    }
    return { source: 'Base Tokenized Stocks API', observedAtMs: Number.isFinite(observedAtMs) ? observedAtMs : Date.now(),
      entries: [...assets.values()].sort((left, right) => left.symbol.localeCompare(right.symbol)), complete };
  }

  async function phoenixCalendar(id: string): Promise<MarketCalendar | null> {
    if (!/^[a-z0-9_]{1,64}$/.test(id)) return null;
    try {
      const data = await fetchRead(`${PHOENIX_CALENDARS}/${id}.json`, 6 * HOUR_MS);
      return marketCalendar(JSON.parse(data.body));
    } catch { return null; }
  }

  async function perpStatsFeed(): Promise<WorkspaceFeed<WorkspacePerpStats> & { complete: boolean }> {
    const catalogue = await perps();
    const calendarIds = [...new Set(catalogue.entries.flatMap((row) => row.calendarId ? [row.calendarId] : []))].slice(0, 8);
    const calendars = new Map((await Promise.all(calendarIds.map(async (id) => [id, await phoenixCalendar(id)] as const))));
    const now = clock();
    const data = await fetchRead(`${PHOENIX}/v1/markets/stats/latest`, 20_000);
    const markets = new Map(catalogue.entries.map((market) => [market.symbol, market]));
    const entries = array(record(JSON.parse(data.body)).markets).flatMap((row) => {
      const market = markets.get(string(record(row).symbol) ?? '');
      if (!market) return [];
      const session = marketSession(market.assetClass, market.calendarId ? calendars.get(market.calendarId) ?? null : null, now);
      return perpStats(row, data.observedAtMs, session) ?? [];
    });
    const missing = catalogue.entries.length - entries.length;
    if (entries.length === 0) throw new Error('Phoenix market stats unavailable');
    return { source: 'Phoenix', observedAtMs: Math.min(...entries.map((row) => row.observedAtMs)), entries, complete: missing === 0 };
  }

  async function logos(): Promise<WorkspaceFeed<WorkspaceLogo>> {
    const [phoenix, base, xstocks] = await Promise.allSettled([perps(), baseStocks(), equities()]);
    const directory = new Map<string, WorkspaceLogo>();
    const add = (symbol: string, url: string | null | undefined, source: WorkspaceLogo['source']) => {
      const key = symbol.trim().toUpperCase();
      if (url && /^[A-Z0-9.]{1,16}$/.test(key) && !directory.has(key)) directory.set(key, { symbol: key, url, source });
    };
    if (phoenix.status === 'fulfilled') for (const row of phoenix.value.entries) add(row.symbol, row.iconUrl, 'Phoenix');
    if (base.status === 'fulfilled') for (const row of base.value.entries) { add(row.underlyingSymbol, row.iconUrl, 'Base Tokenized Stocks API'); add(row.symbol, row.iconUrl, 'Base Tokenized Stocks API'); }
    if (xstocks.status === 'fulfilled') for (const row of xstocks.value.entries) { add(row.underlyingSymbol, row.iconUrl, 'xStocks'); add(row.symbol, row.iconUrl, 'xStocks'); }
    const observed = [phoenix, base, xstocks].flatMap((result) => result.status === 'fulfilled' ? [result.value.observedAtMs] : []);
    if (observed.length === 0) throw new Error('Logo sources unavailable');
    return { source: 'Phoenix, Base Tokenized Stocks API, xStocks', observedAtMs: Math.min(...observed),
      entries: [...directory.values()].sort((left, right) => left.symbol.localeCompare(right.symbol)) };
  }

  return {
    solanaLiquidity: createSolanaLiquidity(fetchRead, geckoKey ? geckoOrigin : undefined),
    async solanaLiquidityAssets() {
      const results = await Promise.allSettled(['AAPLx', 'TSLAx', 'SPYx', 'NVDAx'].map(async (symbol) => {
        const detail = await fetchRead(`${XSTOCKS}/${symbol}`, 300_000);
        const asset = equity(JSON.parse(detail.body));
        const mint = asset?.deployments.find((row) => row.network.toLowerCase() === 'solana')?.address;
        return asset?.symbol === symbol && mint ? { symbol, mint } : null;
      }));
      return { assets: results.flatMap((result) => result.status === 'fulfilled' && result.value ? [result.value] : []) };
    },
    perps,
    equities,
    baseStocks,
    logos,
    perpStats: perpStatsFeed,
    async ondoEquities(): Promise<WorkspaceFeed<WorkspaceEquity> | null> {
      if (!ondoKey) return null;
      const data = await fetchRead(ONDO_METADATA, 300_000);
      const rows: unknown = JSON.parse(data.body);
      if (!Array.isArray(rows)) throw new Error('Ondo asset catalogue unavailable');
      return { source: 'Ondo', observedAtMs: data.observedAtMs, entries: rows.flatMap((value) => ondoAsset(value) ?? []) };
    },
    async options(currency: string, page: number, testnet: boolean): Promise<WorkspaceFeed<ListedOption> & { pages: number }> {
      const data = await fetchRead(`${testnet ? DERIVE_TESTNET : DERIVE}get_all_instruments`, 90_000, JSON.stringify({ instrument_type: 'option', expired: false,
        currency: currency || null, page, page_size: 100 }));
      const decoded = record(JSON.parse(data.body));
      const payload = record(decoded.result ?? decoded);
      if (!Array.isArray(payload.instruments)) throw new Error('Derive instruments unavailable');
      const pages = record(payload.pagination).num_pages;
      const entries = payload.instruments.flatMap((row) => option(row, clock()) ?? []).sort((a, b) => Number(b.active) - Number(a.active)
        || a.expiresAtMs - b.expiresAtMs || a.id.localeCompare(b.id));
      return { entries, pages: typeof pages === 'number' && Number.isSafeInteger(pages) && pages >= 0 ? pages : 1,
        source: testnet ? 'Derive Testnet' : 'Derive', observedAtMs: data.observedAtMs };
    },
    async optionUnderlyings(): Promise<WorkspaceFeed<WorkspaceOptionUnderlying>> {
      const data = await fetchRead(`${DERIVE}get_all_currencies`, 300_000, '{}');
      const decoded = record(JSON.parse(data.body));
      if (!Array.isArray(decoded.result)) throw new Error('Derive currencies unavailable');
      const decimal = (value: unknown) => typeof value === 'string' && /^\d{1,24}(?:\.\d{1,24})?$/.test(value) ? value : null;
      const entries = decoded.result.flatMap((value) => {
        const row = record(value);
        const currency = string(row.currency);
        if (!currency || !/^[A-Z0-9]{1,16}$/.test(currency) || row.option === null || typeof row.option !== 'object') return [];
        return [{ currency, spotPrice: decimal(row.spot_price), spotPrice24h: decimal(row.spot_price_24h) }];
      });
      return { source: 'Derive', observedAtMs: data.observedAtMs, entries };
    },
    async optionTicker(instrument: string, testnet: boolean): Promise<WorkspaceOptionTicker> {
      const data = await fetchRead(`${testnet ? DERIVE_TESTNET : DERIVE}get_ticker`, 10_000, JSON.stringify({ instrument_name: instrument }));
      const decoded = record(JSON.parse(data.body));
      const row = record(decoded.result ?? decoded);
      const at = row.t;
      if (typeof at !== 'number' || !Number.isSafeInteger(at) || at <= 0 || at > clock() + 30_000) throw new Error('Derive ticker unavailable');
      const greeks = record(row.option_pricing);
      return { observedAtMs: at, bid: positiveDecimal(row.b), ask: positiveDecimal(row.a), bidSize: positiveDecimal(row.B), askSize: positiveDecimal(row.A),
        mark: positiveDecimal(row.M), index: positiveDecimal(row.I), delta: decimalText(greeks.d), gamma: decimalText(greeks.g),
        vega: decimalText(greeks.v), theta: decimalText(greeks.t) };
    },
    async fundingMarkets(): Promise<WorkspaceFeed<WorkspaceFundingMarket> & { complete: boolean }> {
      const entries = new Map<number, WorkspaceFundingMarket>();
      const seen = new Set<string>();
      const current = clock();
      let resumeToken: string | null = null;
      let observedAtMs = current;
      for (let page = 0; page < 4; page += 1) {
        const query = new URLSearchParams({ isMatured: 'false', isUiWhitelisted: 'true', limit: '100' });
        if (resumeToken) query.set('resumeToken', resumeToken);
        const response = await fetchRead(`${BOROS}?${query}`, 30_000);
        observedAtMs = page === 0 ? response.observedAtMs : Math.min(observedAtMs, response.observedAtMs);
        const payload = record(JSON.parse(response.body));
        if (!Array.isArray(payload.results)) throw new Error('Boros markets unavailable');
        for (const item of payload.results) {
          const market = fundingMarket(item, current);
          if (market) entries.set(market.id, market);
        }
        resumeToken = string(payload.resumeToken);
        if (!resumeToken || resumeToken.length > 512 || seen.has(resumeToken)) break;
        seen.add(resumeToken);
      }
      return { entries: [...entries.values()].sort((a, b) => a.maturityAtMs - b.maturityAtMs || a.id - b.id),
        complete: resumeToken === null, source: 'Pendle Boros', observedAtMs };
    },
    async equityQuote(symbol: string, side: 'buy' | 'sell', size: string): Promise<WorkspaceEquityQuote> {
      const detail = await fetchRead(`${XSTOCKS}/${encodeURIComponent(symbol)}`, 60_000);
      const asset = equity(JSON.parse(detail.body));
      const mint = asset?.deployments.find((row) => row.network.toLowerCase() === 'solana')?.address;
      if (!asset || asset.symbol !== symbol || asset.issuerHalted || !mint || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) throw new Error('No eligible Solana instrument');
      const data = await fetchRead(`${JUPITER_API}tokens/v2/search?${new URLSearchParams({ query: mint })}`, 300_000);
      const token = array(JSON.parse(data.body)).map(record).find((row) => row.id === mint);
      const decimals = token?.decimals;
      if (typeof decimals !== 'number' || !Number.isSafeInteger(decimals) || decimals < 0 || decimals > 18) throw new Error('Token decimals unavailable');
      const inputDecimals = side === 'buy' ? 6 : decimals;
      const [whole, fraction = ''] = size.split('.');
      if (!whole || fraction.length > inputDecimals) throw new Error('The size uses more precision than the input mint');
      const inputAtoms = BigInt(whole + fraction.padEnd(inputDecimals, '0')).toString();
      if (inputAtoms === '0' || BigInt(inputAtoms) > 18_446_744_073_709_551_615n) throw new Error('Invalid quote size');
      const inputMint = side === 'buy' ? SOLANA_USDC : mint;
      const outputMint = side === 'buy' ? mint : SOLANA_USDC;
      const params = new URLSearchParams({ inputMint, outputMint, amount: inputAtoms });
      const quote = await fetchRead(`${JUPITER_API}swap/v2/order?${params}`, 4_000);
      const row = record(JSON.parse(quote.body));
      const outputAtoms = string(row.outAmount);
      if (row.inputMint !== inputMint || row.outputMint !== outputMint || row.inAmount !== inputAtoms
        || !outputAtoms || !/^[1-9]\d{0,19}$/.test(outputAtoms) || row.transaction) throw new Error('Invalid reference quote');
      return { symbol, side, mint, assetDecimals: decimals, inputAtoms, outputAtoms, router: string(row.router), observedAtMs: quote.observedAtMs };
    },
    async perpContext(symbol: string): Promise<WorkspacePerpContext | null> {
      const catalogue = await perps();
      const market = catalogue.entries.find((row) => row.symbol === symbol);
      if (!market) return null;
      const currentBucket = Math.floor(clock() / HOUR_MS) * HOUR_MS;
      const params = new URLSearchParams({ timeframe: '1h', from: String(currentBucket - 7 * 24 * HOUR_MS),
        to: String(currentBucket), includePartial: 'false', limit: '200' });
      const key = encodeURIComponent(symbol);
      const [book, history] = await Promise.allSettled([
        fetchRead(`${PHOENIX}/v1/view/orderbook/${key}`, 10_000), fetchRead(`${PHOENIX}/v1/candles_v2/${key}?${params}`, 120_000),
      ]);
      const depth = book.status === 'fulfilled' ? record(JSON.parse(book.value.body)) : {};
      const bars = history.status === 'fulfilled' ? record(JSON.parse(history.value.body)).bars : null;
      return {
        market,
        book: book.status === 'fulfilled' && typeof depth.slot === 'number' && Array.isArray(depth.bids) && Array.isArray(depth.asks)
          ? { slot: depth.slot, observedAtMs: book.value.observedAtMs, bids: bookSide(depth.bids, true), asks: bookSide(depth.asks, false) } : null,
        candles: history.status === 'fulfilled' && Array.isArray(bars)
          ? { source: 'Phoenix candle API', observedAtMs: history.value.observedAtMs,
            entries: bars.flatMap((row) => candle(row) ?? []).sort((a, b) => a.startsAtMs - b.startsAtMs) } : null,
      };
    },
    async events(category: Category, query: string): Promise<WorkspaceEventList> {
      const [predictionFeed, calendarFeed] = await Promise.allSettled([
        predictions(category, query), category === 'all' || category === 'economics' ? releaseCalendar() : Promise.resolve(null),
      ]);
      return {
        predictions: predictionFeed.status === 'fulfilled' ? predictionFeed.value : null,
        calendar: calendarFeed.status === 'fulfilled' ? calendarFeed.value : null,
      };
    },
    async eventById(id: string): Promise<WorkspaceEvent | null> {
      if (id.startsWith('bls-')) return (await releases()).entries.find((entry) => entry.id === id) ?? null;
      const fedDate = /^fed-fomc-(20\d{2})(0[1-9]|1[0-2])\d{2}-(?:statement|press-conference|minutes)$/.exec(id);
      if (fedDate) return (await fedMonth(Number(fedDate[1]), Number(fedDate[2]))).entries.find((entry) => entry.id === id) ?? null;
      const response = await fetchRead(`${JUPITER}/events/${encodeURIComponent(id)}`, 30_000);
      const payload = record(JSON.parse(response.body));
      const entry = event(payload.data ?? payload);
      return entry?.id === id ? entry : null;
    },
    async officialPublications() {
      const now = clock();
      const results = await Promise.allSettled(OFFICIAL_NEWS.map(async (feed) => {
        const data = await fetchRead(feed.url, 300_000);
        return officialNews(data.body, feed, now);
      }));
      const entries = new Map<string, WorkspaceHeadline>();
      for (const result of results) {
        if (result.status === 'fulfilled') for (const item of result.value) entries.set(item.url, item);
      }
      return { entries: [...entries.values()].sort((a, b) => (b.publishedAtMs ?? 0) - (a.publishedAtMs ?? 0)),
        unavailableFeeds: results.filter((item) => item.status === 'rejected').length };
    },
    async market(id: string): Promise<{ market: WorkspaceOutcomeMarket | null; depth: WorkspaceOutcomeDepth | null;
      historyToken: string | null; recordedTimesMs: number[] }> {
      const safeId = encodeURIComponent(id);
      const [details, book] = await Promise.allSettled([
        fetchRead(`${JUPITER}/markets/${safeId}`, 10_000), fetchRead(`${JUPITER}/orderbook/${safeId}`, 10_000),
      ]);
      const detail = details.status === 'fulfilled' ? record(JSON.parse(details.value.body)) : {};
      const data = book.status === 'fulfilled' ? record(JSON.parse(book.value.body)) : null;
      const rawIds = detail.clobTokenIds;
      const yesIndex = array(detail.outcomes).findIndex((item) => typeof item === 'string' && item.toLowerCase() === 'yes');
      const yesToken = yesIndex < 0 ? null : string(array(rawIds)[yesIndex]);
      const market = outcome(detail);
      const depth = data !== null && book.status === 'fulfilled' && Array.isArray(data.yes_dollars) && Array.isArray(data.no_dollars)
        ? { observedAtMs: book.value.observedAtMs, yes: depthSide(data.yes_dollars), no: depthSide(data.no_dollars) } : null;
      if (depth && market?.id === id && details.status === 'fulfilled') {
        const { provider, buyYesMicros, sellYesMicros, buyNoMicros, sellNoMicros } = market;
        try { retainedBooks.record(id, { observedAtMs: Math.max(details.value.observedAtMs, depth.observedAtMs), depth,
          market: { provider, buyYesMicros, sellYesMicros, buyNoMicros, sellNoMicros } }); }
        catch { /* Live data stays available if history storage fails. */ }
      }
      let recordedTimesMs: number[] = [];
      try { recordedTimesMs = retainedBooks.timesThrough(id, clock()); }
      catch { /* Live data stays available if the replay index cannot be read. */ }
      return {
        market,
        depth,
        recordedTimesMs,
        historyToken: detail.provider === 'polymarket' && yesToken !== null && /^\d{1,78}$/.test(yesToken) ? yesToken : null,
      };
    },
    bookAt(id: string, atMs: number) {
      return { snapshot: retainedBooks.atOrBefore(id, atMs) };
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
    async companyFilings(symbol: string): Promise<WorkspaceFeed<WorkspaceHeadline>> {
      const source = 'SEC EDGAR';
      const ticker = symbol.replaceAll('.', '-');
      const directory = await fetchRead(SEC_TICKERS, 86_400_000);
      const companies = Object.values(record(JSON.parse(directory.body))).map(record);
      if (!companies.length) throw new Error('SEC ticker directory unavailable');
      const matches = companies.filter((company) => company.ticker === ticker);
      if (matches.length !== 1) return { source, observedAtMs: directory.observedAtMs, entries: [] };
      const cik = String(matches[0]?.cik_str ?? '');
      if (!/^[1-9]\d{0,9}$/.test(cik)) throw new Error('SEC company identity unavailable');
      const submissions = await fetchRead(`${SEC_SUBMISSIONS}${cik.padStart(10, '0')}.json`, 300_000);
      const filingData = record(JSON.parse(submissions.body));
      if (Number(filingData.cik) !== Number(cik) || !array(filingData.tickers).includes(ticker)) throw new Error('SEC filing identity mismatch');
      const recent = record(record(filingData.filings).recent);
      const accessions = array(recent.accessionNumber);
      const forms = array(recent.form);
      const timestamps = array(recent.acceptanceDateTime);
      const items = array(recent.items);
      if (forms.length !== accessions.length || timestamps.length !== accessions.length) throw new Error('SEC filing history unavailable');
      const seen = new Set<string>();
      const entries = accessions.flatMap((accession, index) => {
        const form = string(forms[index]);
        if (!form || typeof accession !== 'string' || !/^\d{10}-\d{2}-\d{6}$/.test(accession) || seen.has(accession)) return [];
        const label = SEC_FORMS.get(form.replace(/\/A$/, ''));
        const stamp = timestamps[index];
        const publishedAtMs = typeof stamp === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(stamp) ? time(stamp) : null;
        if (!label || publishedAtMs === null || publishedAtMs > submissions.observedAtMs) return [];
        seen.add(accession);
        const filingItems = string(items[index])?.split(',').map((item) => item.trim());
        return [{ source, publishedAtMs, title: `${form} / ${filingItems?.includes('2.02') ? 'Financial results' : label}`,
          url: `https://www.sec.gov/Archives/edgar/data/${cik}/${accession.replaceAll('-', '')}/${accession}-index.html` }];
      }).sort((a, b) => b.publishedAtMs - a.publishedAtMs).slice(0, 25);
      return { source, observedAtMs: submissions.observedAtMs, entries };
    },
  };
}
