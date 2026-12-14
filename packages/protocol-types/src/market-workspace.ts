import type { MarketSession } from './market-session.js';

export interface WorkspaceOutcomeMarket {
  readonly id: string;
  readonly title: string;
  readonly provider: string;
  readonly status: string;
  readonly result: string | null;
  readonly closeAtMs: number | null;
  readonly resolvedAtMs: number | null;
  readonly rules: string | null;
  readonly buyYesMicros: number | null;
  readonly sellYesMicros: number | null;
  readonly buyNoMicros: number | null;
  readonly sellNoMicros: number | null;
}

export interface WorkspaceEvent {
  readonly id: string;
  readonly title: string;
  readonly category: string;
  readonly source: string;
  readonly sourceUrl: string;
  readonly releaseAtMs: number | null;
  readonly closeAtMs: number | null;
  readonly tags: readonly string[];
  readonly markets: readonly WorkspaceOutcomeMarket[];
}

export interface WorkspaceFeed<T> {
  readonly source: string;
  readonly observedAtMs: number;
  readonly entries: readonly T[];
}

export interface WorkspaceEventList {
  readonly predictions: WorkspaceFeed<WorkspaceEvent> | null;
  readonly calendar: WorkspaceFeed<WorkspaceEvent> | null;
}

export interface WorkspaceOutcomeDepth {
  readonly observedAtMs: number;
  readonly yes: readonly WorkspaceDepthLevel[];
  readonly no: readonly WorkspaceDepthLevel[];
}

export interface WorkspaceDepthLevel {
  readonly priceMicros: number;
  readonly contracts: string;
}

export interface WorkspaceOutcomeObservation {
  readonly atMs: number;
  readonly yesPriceMicros: number;
}

export interface WorkspaceEquity {
  readonly symbol: string;
  readonly name: string;
  readonly underlyingSymbol: string;
  readonly issuerHalted: boolean | null;
  readonly issuerSession: string | null;
  readonly classification: string | null;
  readonly iconUrl?: string | null;
  readonly deployments: readonly { readonly network: string; readonly address: string }[];
  readonly description?: string | null;
  readonly multiplier?: string | null;
  readonly totalSupply?: string | null;
  readonly isin?: string | null;
  readonly adgmIsin?: string | null;
  readonly pausedFeatures?: readonly number[];
  readonly navPrice?: string | null;
  readonly navPriceUpdatedAtMs?: number | null;
  readonly firstMintDateMs?: number | null;
}

export interface WorkspaceHeadline {
  readonly title: string;
  readonly url: string;
  readonly publishedAtMs: number | null;
  readonly source: string;
  readonly releaseSeries?: 'cpi' | 'employment';
}

export interface WorkspacePerp {
  readonly symbol: string;
  readonly name: string;
  readonly assetClass: string | null;
  readonly venueStatus: string;
  readonly marketAccount: string;
  readonly earnings: readonly { date: string; session: 'amc' | 'bmo' | null }[];
  readonly iconUrl?: string | null;
  readonly maxLeverage?: number | null;
  readonly takerFeeBps?: number | null;
  readonly makerFeeBps?: number | null;
  readonly isolatedOnly?: boolean;
  readonly calendarId?: string | null;
  readonly displayColor?: string | null;
  readonly description?: string | null;
  readonly tags?: readonly string[];
  /** Maintenance requirement as a share of initial margin at max leverage, in basis points. */
  readonly maintenanceRatioBps?: number | null;
}

export interface WorkspacePerpStats {
  readonly symbol: string;
  readonly markPrice: string;
  readonly oraclePrice: string | null;
  readonly prevDayMarkPrice: string | null;
  readonly changeBps: number | null;
  readonly openInterestBase: string | null;
  readonly dayVolumeUsd: string | null;
  readonly fundingRateHourly: string | null;
  readonly fundingRateAnnualized: string | null;
  readonly observedAtMs: number;
  readonly session: MarketSession;
}

export interface WorkspaceLogo {
  readonly symbol: string;
  readonly url: string;
  readonly source: 'Phoenix' | 'Base Tokenized Stocks API' | 'xStocks';
}

export interface WorkspacePerpCandle {
  readonly startsAtMs: number;
  readonly closesAtMs: number;
  readonly open: string;
  readonly high: string;
  readonly low: string;
  readonly close: string;
  readonly source: string;
}

export interface WorkspacePerpContext {
  readonly market: WorkspacePerp;
  readonly book: {
    readonly slot: number;
    readonly observedAtMs: number;
    readonly bids: readonly (readonly [string, string])[];
    readonly asks: readonly (readonly [string, string])[];
  } | null;
  readonly candles: WorkspaceFeed<WorkspacePerpCandle> | null;
}

export interface WorkspaceEquityQuote {
  readonly symbol: string;
  readonly side: 'buy' | 'sell';
  readonly mint: string;
  readonly assetDecimals: number;
  readonly inputAtoms: string;
  readonly outputAtoms: string;
  readonly router: string | null;
  readonly observedAtMs: number;
}

export interface WorkspaceFundingMarket {
  readonly id: number;
  readonly address: string;
  readonly name: string;
  readonly symbol: string;
  readonly underlying: string | null;
  readonly fundingSource: string | null;
  readonly spread: boolean;
  readonly maturityAtMs: number;
  readonly settlementSeconds: number | null;
  readonly nextSettlementAtMs: number | null;
  readonly markApr: string | null;
  readonly midApr: string | null;
  readonly floatingApr: string | null;
}

export interface WorkspaceOption {
  readonly id: string;
  readonly underlying: string;
  readonly quoteAsset: string;
  readonly kind: 'put' | 'call';
  readonly strike: string;
  readonly expiresAtMs: number;
  readonly minimumAmount: string | null;
  readonly active: boolean;
}

export interface WorkspaceOptionUnderlying {
  readonly currency: string;
  readonly spotPrice: string | null;
  readonly spotPrice24h: string | null;
}

export interface WorkspaceOptionTicker {
  readonly observedAtMs: number;
  readonly bid: string | null;
  readonly ask: string | null;
  readonly bidSize: string | null;
  readonly askSize: string | null;
  readonly mark: string | null;
  readonly index: string | null;
  readonly delta: string | null;
  readonly gamma: string | null;
  readonly vega: string | null;
  readonly theta: string | null;
}

export interface SolanaLiquidityPool {
  readonly address: string;
  readonly name: string;
  readonly dex: string;
  readonly counterMint: string;
  readonly priceUsd: number | null;
  readonly reservesUsd: number;
  readonly volume24hUsd: number | null;
}

export interface SolanaLiquidityPools {
  readonly mint: string;
  readonly source: 'CoinGecko API' | 'GeckoTerminal';
  readonly observedAtMs: number;
  readonly pools: readonly SolanaLiquidityPool[];
}

export interface SolanaLiquidityHistory {
  readonly pool: string;
  readonly mint: string;
  readonly source: SolanaLiquidityPools['source'];
  readonly observedAtMs: number;
  readonly hoursObserved: number;
  readonly worstDropBps: number | null;
  readonly candles: readonly {
    readonly startsAtMs: number;
    readonly open: number;
    readonly high: number;
    readonly low: number;
    readonly close: number;
    readonly volumeUsd: number;
  }[];
}
