import type {
  MarketSession,
  WorkspaceEquity,
  WorkspaceFundingMarket,
  WorkspaceOptionUnderlying,
  WorkspacePerp,
  WorkspacePerpStats,
} from '@naryx/protocol-types';

export type UniverseClass = 'stock' | 'etf' | 'index' | 'crypto' | 'fx' | 'commodity';

export interface MarketUniverseRow {
  readonly ticker: string;
  readonly name: string;
  readonly assetClass: UniverseClass;
  readonly iconUrl: string | null;
  readonly featured: boolean;
  readonly session: MarketSession | null;
  readonly price: number | null;
  readonly changeBps: number | null;
  readonly dayVolumeUsd: number | null;
  readonly openInterestUsd: number | null;
  readonly fundingAprPercent: number | null;
  readonly maxLeverage: number | null;
  readonly takerFeeBps: number | null;
  readonly perp: string | null;
  readonly baseStock: string | null;
  readonly xstock: string | null;
  readonly optionCurrency: string | null;
  readonly rateMarkets: number;
  readonly venues: number;
}

export interface MarketUniverseInput {
  readonly perps?: readonly WorkspacePerp[];
  readonly stats?: readonly WorkspacePerpStats[];
  readonly baseStocks?: readonly WorkspaceEquity[];
  readonly xstocks?: readonly WorkspaceEquity[];
  readonly optionUnderlyings?: readonly WorkspaceOptionUnderlying[];
  readonly fundingMarkets?: readonly WorkspaceFundingMarket[];
}

const ALIASES: Readonly<Record<string, string>> = { WTI: 'WTIOIL', XAUT: 'GOLD' };
const INDEXES: Readonly<Record<string, string>> = { US500: 'US 500 index', US100: 'US 100 index' };
const NAMES: Readonly<Record<string, string>> = { BRENTOIL: 'Brent crude oil' };
const COMMODITIES = new Set(['GOLD', 'SILVER', 'COPPER', 'WTIOIL', 'BRENTOIL']);
const ETF_NAME = /\bETFs?\b/i;

type Draft = {
  -readonly [K in keyof MarketUniverseRow]: MarketUniverseRow[K];
};

function finite(value: string | null | undefined): number | null {
  if (value === null || value === undefined || value.trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function ticker(value: string): string {
  return value.trim().toUpperCase();
}

function aliased(value: string): string {
  const upper = ticker(value);
  return ALIASES[upper] ?? upper;
}

function perpClass(perp: WorkspacePerp): UniverseClass {
  if (perp.assetClass === 'crypto') return 'crypto';
  if (perp.assetClass === 'fx') return 'fx';
  if (perp.assetClass === 'commodities') return 'commodity';
  return perp.tags?.includes('etf') || ETF_NAME.test(perp.name) ? 'etf' : 'stock';
}

function blank(ticker: string, name: string, assetClass: UniverseClass): Draft {
  return { ticker, name, assetClass, iconUrl: null, featured: false, session: null, price: null, changeBps: null, dayVolumeUsd: null,
    openInterestUsd: null, fundingAprPercent: null, maxLeverage: null, takerFeeBps: null, perp: null, baseStock: null, xstock: null,
    optionCurrency: null, rateMarkets: 0, venues: 0 };
}

/**
 * One row per underlying, merging every venue that lists it: Phoenix perpetuals, Base tokenized stocks, xStocks, Derive
 * options and Boros funding-rate markets. Prices and 24h figures come from the perpetual venue first, then the option venue.
 */
export function buildMarketUniverse(input: MarketUniverseInput): MarketUniverseRow[] {
  const rows = new Map<string, Draft>();
  const row = (key: string, name: string, assetClass: UniverseClass) => {
    let current = rows.get(key);
    if (!current) {
      current = blank(key, name, assetClass);
      rows.set(key, current);
    }
    return current;
  };

  const stats = new Map((input.stats ?? []).map((entry) => [entry.symbol.toUpperCase(), entry]));
  for (const perp of input.perps ?? []) {
    const current = row(ticker(perp.symbol), perp.name, perpClass(perp));
    if (current.perp) continue;
    current.perp = perp.symbol;
    current.name = perp.name;
    current.assetClass = perpClass(perp);
    current.iconUrl = perp.iconUrl ?? current.iconUrl;
    current.featured = perp.tags?.includes('featured') ?? false;
    current.maxLeverage = perp.maxLeverage ?? null;
    current.takerFeeBps = perp.takerFeeBps ?? null;
    const live = stats.get(perp.symbol.toUpperCase());
    if (live) {
      current.session = live.session;
      current.price = finite(live.markPrice);
      current.changeBps = live.changeBps;
      current.dayVolumeUsd = finite(live.dayVolumeUsd);
      const openInterest = finite(live.openInterestBase);
      current.openInterestUsd = openInterest !== null && current.price !== null ? openInterest * current.price : null;
      current.fundingAprPercent = finite(live.fundingRateAnnualized);
    }
  }

  for (const [list, field] of [[input.baseStocks, 'baseStock'], [input.xstocks, 'xstock']] as const) {
    for (const equity of list ?? []) {
      if (!equity.underlyingSymbol) continue;
      const name = equity.name.replace(/\s+xStock$/i, '').trim() || equity.underlyingSymbol;
      const current = row(ticker(equity.underlyingSymbol), name, ETF_NAME.test(equity.name) ? 'etf' : 'stock');
      if (current[field]) continue;
      current[field] = equity.symbol;
      current.iconUrl ??= equity.iconUrl ?? null;
      current.price ??= finite(equity.navPrice);
    }
  }

  for (const option of input.optionUnderlyings ?? []) {
    const key = aliased(option.currency);
    const known = rows.get(key);
    const current = known ?? row(key, INDEXES[key] ?? key, INDEXES[key] ? 'index' : COMMODITIES.has(key) ? 'commodity' : 'crypto');
    current.optionCurrency ??= option.currency;
    if (current.price === null) {
      current.price = finite(option.spotPrice);
      const previous = finite(option.spotPrice24h);
      if (current.price !== null && previous !== null && previous > 0) current.changeBps = Math.round((current.price - previous) / previous * 10_000);
    }
  }

  for (const market of input.fundingMarkets ?? []) {
    if (!market.underlying) continue;
    const key = aliased(market.underlying);
    row(key, NAMES[key] ?? key, COMMODITIES.has(key) ? 'commodity' : 'crypto').rateMarkets += 1;
  }

  const output = [...rows.values()].map((entry) => ({
    ...entry,
    venues: [entry.perp, entry.baseStock, entry.xstock, entry.optionCurrency].filter(Boolean).length + (entry.rateMarkets > 0 ? 1 : 0),
  }));
  return output.sort((a, b) => (b.dayVolumeUsd ?? -1) - (a.dayVolumeUsd ?? -1) || b.venues - a.venues || a.ticker.localeCompare(b.ticker));
}
