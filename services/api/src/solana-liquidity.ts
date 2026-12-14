import { isAddress } from '@solana/addresses';
import type { SolanaLiquidityHistory, SolanaLiquidityPool, SolanaLiquidityPools } from '@naryx/protocol-types';

export const COINGECKO_PRO = 'https://pro-api.coingecko.com/api/v3/onchain/';
export const COINGECKO_DEMO = 'https://api.coingecko.com/api/v3/onchain/';
const GECKOTERMINAL = 'https://api.geckoterminal.com/api/v2/';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const WSOL = 'So11111111111111111111111111111111111111112';
const HOUR = 3_600_000;
const MIN_OBSERVATIONS = 12;
type MarketRead = (url: string, ttlMs: number) => Promise<{ observedAtMs: number; body: string }>;

function object(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function number(value: unknown): number | null {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d{1,20}(?:\.\d{1,50})?$/.test(value))) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 1e18 ? parsed : null;
}

function related(row: Record<string, unknown>, name: string): string {
  const id = object(object(object(row.relationships)[name]).data).id;
  return typeof id === 'string' ? id : '';
}

function poolFromRow(value: unknown, mint: string): SolanaLiquidityPool | null {
  const row = object(value);
  const attributes = object(row.attributes);
  const address = attributes.address;
  const name = attributes.name;
  const base = related(row, 'base_token').replace(/^solana_/, '');
  const quote = related(row, 'quote_token').replace(/^solana_/, '');
  const counterMint = base === mint ? quote : quote === mint ? base : null;
  const dex = related(row, 'dex');
  const reservesUsd = number(attributes.reserve_in_usd);
  if (typeof address !== 'string' || !isAddress(address) || typeof name !== 'string' || name.length > 100
    || !dex || dex.length > 64 || (counterMint !== USDC && counterMint !== WSOL) || counterMint === mint
    || reservesUsd === null || reservesUsd === 0) return null;
  return { address, name, dex, counterMint, reservesUsd, priceUsd: number(base === mint ? attributes.base_token_price_usd : attributes.quote_token_price_usd),
    volume24hUsd: number(object(attributes.volume_usd).h24) };
}

function parseCandles(values: unknown, completedHour: number): SolanaLiquidityHistory['candles'] {
  if (!Array.isArray(values)) throw new Error('Pool history unavailable');
  const bars = new Map<number, SolanaLiquidityHistory['candles'][number]>();
  for (const entry of values.slice(0, 169)) {
    if (!Array.isArray(entry) || entry.length !== 6) continue;
    const [seconds, open, high, low, close, volumeUsd] = entry;
    const startsAtMs = Number(seconds) * 1_000;
    if (typeof seconds !== 'number' || !Number.isSafeInteger(startsAtMs) || startsAtMs % HOUR !== 0
      || startsAtMs >= completedHour || startsAtMs < completedHour - 169 * HOUR
      || ![open, high, low, close, volumeUsd].every((value) => typeof value === 'number' && number(value) !== null)
      || !(low > 0 && low <= Math.min(open, close) && high >= Math.max(open, close))) continue;
    bars.set(startsAtMs, { startsAtMs, open, high, low, close, volumeUsd });
  }
  return [...bars.values()].sort((a, b) => a.startsAtMs - b.startsAtMs);
}

export function measureHourlyDownside(candles: SolanaLiquidityHistory['candles'], completedHour: number) {
  let hoursObserved = 0;
  let worst = 0;
  for (const [index, bar] of candles.entries()) {
    const previous = candles[index - 1];
    if (!previous || bar.startsAtMs < completedHour - 24 * HOUR || bar.startsAtMs - previous.startsAtMs !== HOUR) continue;
    hoursObserved += 1;
    worst = Math.max(worst, (previous.close - bar.low) / previous.close);
  }
  return { hoursObserved, worstDropBps: hoursObserved >= MIN_OBSERVATIONS ? Math.ceil(worst * 10_000) : null };
}

export function createSolanaLiquidity(read: MarketRead, origin: string = GECKOTERMINAL) {
  const source: SolanaLiquidityPools['source'] = origin === GECKOTERMINAL ? 'GeckoTerminal' : 'CoinGecko API';
  async function pools(mint: string): Promise<SolanaLiquidityPools> {
    const path = `${origin}networks/solana/tokens/${mint}/pools`;
    const response = await read(path, 60_000);
    const rows = object(JSON.parse(response.body)).data;
    if (!Array.isArray(rows)) throw new Error('Pool list unavailable');
    const unique = new Map<string, SolanaLiquidityPool>();
    for (const value of rows.slice(0, 20)) {
      const pool = poolFromRow(value, mint);
      if (pool) unique.set(pool.address, pool);
    }
    return { mint, source, observedAtMs: response.observedAtMs,
      pools: [...unique.values()].sort((a, b) => (b.volume24hUsd ?? 0) - (a.volume24hUsd ?? 0)).slice(0, 12) };
  }
  return {
    pools,
    async history(mint: string, pool: string): Promise<SolanaLiquidityHistory | null> {
      const available = await pools(mint);
      if (!available.pools.some(({ address }) => address === pool)) return null;
      const query = new URLSearchParams({ aggregate: '1', limit: '169', currency: 'usd', token: mint, include_empty_intervals: 'false' });
      const response = await read(`${origin}networks/solana/pools/${pool}/ohlcv/hour?${query}`, 120_000);
      const completedHour = Math.floor(response.observedAtMs / HOUR) * HOUR;
      const values = object(object(object(JSON.parse(response.body)).data).attributes).ohlcv_list;
      const candles = parseCandles(values, completedHour);
      return { pool, mint, source, observedAtMs: response.observedAtMs, candles, ...measureHourlyDownside(candles, completedHour) };
    },
  };
}
