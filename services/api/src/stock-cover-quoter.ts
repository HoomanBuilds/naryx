import { coverQuoteTypedData, coverWindow, priceCoverQuote, realizedVolatility, stockSymbol, type CoverQuote, type CoverTouchDirection } from '@naryx/sdk';
import { randomBytes } from 'node:crypto';
import { createPublicClient, getAddress, http, isAddress, parseAbi, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const HOUR = 3_600n;
const MAX_HORIZON_SECONDS = 86_400n;
const MAX_UINT64 = (1n << 64n) - 1n;
const MAX_UINT128 = (1n << 128n) - 1n;
const TICKER = /^[A-Z0-9]{1,31}$/;
const UNSIGNED = /^[1-9]\d{0,38}$/;

const RELAY_ABI = parseAbi([
  'function peek(bytes32 symbol) view returns (uint256 priceE8, uint256 publishTime)',
  'function extremes(bytes32 symbol, uint256 fromHour, uint256 toHour) view returns (uint256 lowE8, uint256 highE8, uint256 posts)',
]);

export interface StockCoverReads {
  relayPrice(symbol: Hex): Promise<{ priceE8: bigint; publishTime: bigint }>;
  relayExtremes(symbol: Hex, fromHour: bigint, toHour: bigint): Promise<{ lowE8: bigint; highE8: bigint; posts: bigint }>;
  hourlyCloses(ticker: string): Promise<readonly number[]>;
}

export interface StockCoverQuoterOptions {
  readonly chainId: number;
  readonly cover: Address;
  readonly quoterKey: Hex;
  readonly reads: StockCoverReads;
  readonly nowSeconds: () => bigint;
  readonly nonce?: () => bigint;
  readonly loadBps?: number;
  readonly maxPriceAgeSeconds?: bigint;
  readonly ttlSeconds?: bigint;
}

export interface StockCoverQuoteRequest {
  readonly buyer: string;
  readonly ticker: string;
  readonly direction: string;
  readonly levelE8: string;
  readonly payoutAtoms: string;
  readonly horizonSeconds: string;
}

export type StockCoverQuoteCode = 'INVALID_REQUEST' | 'STALE_PRICE' | 'NO_VOLATILITY' | 'WRONG_SIDE' | 'ALREADY_TOUCHED' | 'NOT_QUOTABLE';

export class StockCoverQuoteError extends Error {
  readonly code: StockCoverQuoteCode;
  constructor(code: StockCoverQuoteCode, message: string) {
    super(message);
    this.code = code;
  }
}

export interface SignedStockCoverQuote {
  readonly quote: Record<keyof CoverQuote, string | number>;
  readonly signature: Hex;
  readonly quoter: Address;
  readonly spotE8: string;
  readonly volatility: number;
}

function parseRequest(request: StockCoverQuoteRequest) {
  const invalid = (message: string) => new StockCoverQuoteError('INVALID_REQUEST', message);
  if (!isAddress(request.buyer)) throw invalid('Buyer must be an address.');
  if (!TICKER.test(request.ticker)) throw invalid('Ticker must be 1 to 31 uppercase letters or digits.');
  if (request.direction !== 'down' && request.direction !== 'up') throw invalid('Direction must be down or up.');
  if (!UNSIGNED.test(request.levelE8) || BigInt(request.levelE8) > MAX_UINT64) throw invalid('Level must be a positive uint64.');
  if (!UNSIGNED.test(request.payoutAtoms) || BigInt(request.payoutAtoms) > MAX_UINT128) throw invalid('Payout must be a positive uint128.');
  if (!UNSIGNED.test(request.horizonSeconds) || BigInt(request.horizonSeconds) > MAX_HORIZON_SECONDS) throw invalid('Horizon must be 1 to 86400 seconds.');
  return { buyer: getAddress(request.buyer), ticker: request.ticker, direction: request.direction as CoverTouchDirection,
    levelE8: BigInt(request.levelE8), payoutAtoms: BigInt(request.payoutAtoms), horizonSeconds: BigInt(request.horizonSeconds) };
}

/** Prices and signs touch cover quotes from the onchain relay price, realized volatility, and the window's recorded extremes. */
export function createStockCoverQuoter(options: StockCoverQuoterOptions) {
  const account = privateKeyToAccount(options.quoterKey);
  const loadBps = options.loadBps ?? 1_500;
  const maxPriceAge = options.maxPriceAgeSeconds ?? 180n;
  const ttl = options.ttlSeconds ?? 120n;
  const nonce = options.nonce ?? (() => BigInt(`0x${randomBytes(16).toString('hex')}`));

  return {
    quoter: account.address,
    async quote(request: StockCoverQuoteRequest): Promise<SignedStockCoverQuote> {
      const input = parseRequest(request);
      const symbol = stockSymbol(input.ticker);
      const now = options.nowSeconds();
      const price = await options.reads.relayPrice(symbol);
      if (price.priceE8 === 0n || price.publishTime === 0n || now - price.publishTime > maxPriceAge) {
        throw new StockCoverQuoteError('STALE_PRICE', 'The relay has no fresh price for this ticker.');
      }
      const volatility = realizedVolatility(await options.reads.hourlyCloses(input.ticker), 3_600);
      if (volatility === null || volatility === 0) throw new StockCoverQuoteError('NO_VOLATILITY', 'Not enough price history to price a cover.');
      const below = input.direction === 'down';
      if (below ? input.levelE8 >= price.priceE8 : input.levelE8 <= price.priceE8) {
        throw new StockCoverQuoteError('WRONG_SIDE', `The level must be ${below ? 'below' : 'above'} the current price.`);
      }
      const { startHour } = coverWindow(now, input.horizonSeconds);
      const seen = await options.reads.relayExtremes(symbol, startHour, now / HOUR * HOUR + HOUR);
      if (seen.posts > 0n && (below ? seen.lowE8 <= input.levelE8 : seen.highE8 >= input.levelE8)) {
        throw new StockCoverQuoteError('ALREADY_TOUCHED', 'The price already reached this level in the current hour; it can be covered from the next hour.');
      }
      const quote = priceCoverQuote({ ...input, spotE8: price.priceE8, volatility, nowSeconds: now, loadBps, quoteTtlSeconds: ttl,
        nonce: nonce(), windowLowE8: seen.posts > 0n ? seen.lowE8 : null, windowHighE8: seen.posts > 0n ? seen.highE8 : null });
      if (!quote) throw new StockCoverQuoteError('NOT_QUOTABLE', 'This level is too likely to be touched to cover.');
      const signature = await account.signTypedData(coverQuoteTypedData(options.chainId, options.cover, quote));
      const encoded = Object.fromEntries(Object.entries(quote).map(([key, value]) => [key, typeof value === 'bigint' ? value.toString() : value]));
      return { quote: encoded as SignedStockCoverQuote['quote'], signature, quoter: account.address, spotE8: price.priceE8.toString(), volatility };
    },
  };
}

export type StockCoverQuoter = ReturnType<typeof createStockCoverQuoter>;

/** Relay reads over JSON-RPC; candle closes come from the caller. */
export function rpcStockCoverReads(rpcUrl: string, relay: Address, hourlyCloses: StockCoverReads['hourlyCloses']): StockCoverReads {
  const client = createPublicClient({ transport: http(rpcUrl) });
  const address = getAddress(relay);
  return {
    async relayPrice(symbol) {
      const [priceE8, publishTime] = await client.readContract({ address, abi: RELAY_ABI, functionName: 'peek', args: [symbol] });
      return { priceE8, publishTime };
    },
    async relayExtremes(symbol, fromHour, toHour) {
      const [lowE8, highE8, posts] = await client.readContract({ address, abi: RELAY_ABI, functionName: 'extremes', args: [symbol, fromHour, toHour] });
      return { lowE8, highE8, posts };
    },
    hourlyCloses,
  };
}
