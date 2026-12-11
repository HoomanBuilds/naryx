import { getAddress, hashTypedData, stringToHex, type Address, type Hex } from 'viem';
import { touchCoverPremium, touchProbability } from './touch-probability.js';

export const COVER_QUOTE_TYPES = {
  CoverQuote: [
    { name: 'buyer', type: 'address' },
    { name: 'symbol', type: 'bytes32' },
    { name: 'startHour', type: 'uint64' },
    { name: 'endHour', type: 'uint64' },
    { name: 'direction', type: 'uint8' },
    { name: 'levelE8', type: 'uint64' },
    { name: 'payoutAtoms', type: 'uint128' },
    { name: 'premiumAtoms', type: 'uint128' },
    { name: 'expiry', type: 'uint64' },
    { name: 'nonce', type: 'uint256' },
  ],
} as const;

export const COVER_DIRECTION = { down: 0, up: 1 } as const;
export type CoverTouchDirection = keyof typeof COVER_DIRECTION;

export interface CoverQuote {
  readonly buyer: Address;
  readonly symbol: Hex;
  readonly startHour: bigint;
  readonly endHour: bigint;
  readonly direction: number;
  readonly levelE8: bigint;
  readonly payoutAtoms: bigint;
  readonly premiumAtoms: bigint;
  readonly expiry: bigint;
  readonly nonce: bigint;
}

const HOUR = 3_600n;
const MAX_WINDOW_HOURS = 24n;
const MAX_UINT64 = (1n << 64n) - 1n;
const MAX_UINT128 = (1n << 128n) - 1n;
const SYMBOL = /^[A-Z0-9]{1,31}$/;

/** A ticker as the right-padded bytes32 the stock contracts key markets by. */
export function stockSymbol(ticker: string): Hex {
  if (!SYMBOL.test(ticker)) throw new Error('Ticker must be 1 to 31 uppercase letters or digits');
  return stringToHex(ticker, { size: 32 });
}

export function coverQuoteTypedData(chainId: number, verifyingContract: Address, quote: CoverQuote) {
  return {
    domain: { name: 'NaryxTouchCover', version: '1', chainId, verifyingContract: getAddress(verifyingContract) },
    types: COVER_QUOTE_TYPES,
    primaryType: 'CoverQuote' as const,
    message: { ...quote, buyer: getAddress(quote.buyer) },
  };
}

export function coverQuoteDigest(chainId: number, verifyingContract: Address, quote: CoverQuote): Hex {
  return hashTypedData(coverQuoteTypedData(chainId, verifyingContract, quote));
}

/**
 * The covered window for a horizon starting now: from the current hour bucket to the first hour boundary at least
 * horizonSeconds away, capped at the contract's 24 hour window.
 */
export function coverWindow(nowSeconds: bigint, horizonSeconds: bigint): { startHour: bigint; endHour: bigint } {
  if (nowSeconds < 0n || horizonSeconds <= 0n) throw new Error('Invalid cover window');
  const startHour = nowSeconds / HOUR * HOUR;
  const wanted = (nowSeconds + horizonSeconds + HOUR - 1n) / HOUR * HOUR;
  const endHour = wanted - startHour > MAX_WINDOW_HOURS * HOUR ? startHour + MAX_WINDOW_HOURS * HOUR : wanted;
  return { startHour, endHour: endHour === startHour ? startHour + HOUR : endHour };
}

export interface PriceCoverInput {
  readonly buyer: Address;
  readonly ticker: string;
  readonly direction: CoverTouchDirection;
  readonly levelE8: bigint;
  readonly spotE8: bigint;
  readonly payoutAtoms: bigint;
  readonly volatility: number;
  readonly nowSeconds: bigint;
  readonly horizonSeconds: bigint;
  readonly loadBps: number;
  readonly quoteTtlSeconds: bigint;
  readonly nonce: bigint;
  /** Extremes already recorded in the window; a window that has already touched is never quoted. */
  readonly windowLowE8?: bigint | null;
  readonly windowHighE8?: bigint | null;
}

/**
 * An unsigned cover quote priced from the touch probability over the remaining window. Returns null when the level is
 * already touched or on the wrong side of spot, the premium would reach the payout, or any field is out of range.
 */
export function priceCoverQuote(input: PriceCoverInput): CoverQuote | null {
  const below = input.direction === 'down';
  if (input.levelE8 <= 0n || input.spotE8 <= 0n || input.levelE8 > MAX_UINT64 || input.payoutAtoms > MAX_UINT128) return null;
  if (below ? input.levelE8 >= input.spotE8 : input.levelE8 <= input.spotE8) return null;
  if (below ? input.windowLowE8 != null && input.windowLowE8 <= input.levelE8 : input.windowHighE8 != null && input.windowHighE8 >= input.levelE8) return null;
  if (input.quoteTtlSeconds <= 0n || input.nonce < 0n) return null;
  const { startHour, endHour } = coverWindow(input.nowSeconds, input.horizonSeconds);
  const probability = touchProbability({ spot: Number(input.spotE8), level: Number(input.levelE8), volatility: input.volatility,
    horizonSeconds: Number(endHour - input.nowSeconds) });
  if (probability === null) return null;
  const premiumAtoms = touchCoverPremium(probability, input.payoutAtoms, input.loadBps);
  if (premiumAtoms === null) return null;
  const expiry = input.nowSeconds + input.quoteTtlSeconds;
  return { buyer: getAddress(input.buyer), symbol: stockSymbol(input.ticker), startHour, endHour, direction: COVER_DIRECTION[input.direction],
    levelE8: input.levelE8, payoutAtoms: input.payoutAtoms, premiumAtoms, expiry: expiry < endHour ? expiry : endHour - 1n, nonce: input.nonce };
}
