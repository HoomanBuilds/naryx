import { createPublicClient, createWalletClient, getAddress, http, parseAbi, stringToHex, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

// Stock price relay: reads the public Phoenix bulk market stats (signerless) and posts the mark prices to the Naryx
// price relay on a local chain or Base Sepolia, so stock tokens, isolated perps and touch covers price off the same
// marks a venue shows. Mainnet chains are refused by chain id before any write.

export const PHOENIX_STATS_URL = 'https://perp-api.phoenix.trade/v1/markets/stats/latest';
export const RELAY_CHAIN_IDS: ReadonlySet<number> = new Set([31_337, 31_338, 84_532]);
const MAX_FUTURE_SECONDS = 30n;
const MAX_UINT64 = (1n << 64n) - 1n;
const DECIMAL = /^(0|[1-9]\d{0,18})(?:\.(\d{1,30}))?$/;
const TICKER = /^[A-Z0-9]{1,31}$/;

export const PRICE_RELAY_ABI = parseAbi([
  'struct PriceUpdate { bytes32 symbol; uint64 priceE8; uint64 publishTime; }',
  'function post(PriceUpdate[] updates) returns (uint256 accepted)',
  'function peek(bytes32 symbol) view returns (uint256 priceE8, uint256 publishTime)',
]);

export interface RelayUpdate {
  readonly symbol: Hex;
  readonly priceE8: bigint;
  readonly publishTime: bigint;
}

/** A positive decimal (number or string) as an 8-decimal integer, rounded half up; null when not exact-parseable. */
export function decimalToE8(value: unknown): bigint | null {
  const text = typeof value === 'number' && Number.isFinite(value) ? value.toFixed(10) : typeof value === 'string' ? value : null;
  const match = text === null ? null : DECIMAL.exec(text);
  if (!match) return null;
  const fraction = (match[2] ?? '').padEnd(9, '0');
  const rounded = BigInt(match[1]!) * 100_000_000n + BigInt(fraction.slice(0, 8)) + (Number(fraction[8]) >= 5 ? 1n : 0n);
  return rounded > 0n && rounded <= MAX_UINT64 ? rounded : null;
}

/** Relay updates for the requested tickers from a Phoenix bulk stats payload; malformed, stale-future or unknown rows are dropped. */
export function phoenixRelayUpdates(payload: unknown, tickers: readonly string[], nowSeconds: bigint): RelayUpdate[] {
  const wanted = new Set(tickers.filter((ticker) => TICKER.test(ticker)));
  const rows = typeof payload === 'object' && payload !== null && Array.isArray((payload as { markets?: unknown }).markets)
    ? (payload as { markets: unknown[] }).markets : [];
  const seen = new Set<string>();
  const updates: RelayUpdate[] = [];
  for (const value of rows) {
    if (typeof value !== 'object' || value === null) continue;
    const row = value as Record<string, unknown>;
    const ticker = typeof row.symbol === 'string' ? row.symbol : '';
    if (!wanted.has(ticker) || seen.has(ticker)) continue;
    const priceE8 = decimalToE8(row.mark_price);
    const stamp = typeof row.timestamp_ms === 'string' && /^\d{1,16}$/.test(row.timestamp_ms) ? BigInt(row.timestamp_ms) / 1_000n : null;
    if (priceE8 === null || stamp === null || stamp === 0n || stamp > nowSeconds + MAX_FUTURE_SECONDS) continue;
    seen.add(ticker);
    updates.push({ symbol: stringToHex(ticker, { size: 32 }), priceE8, publishTime: stamp });
  }
  return updates;
}

export interface RelayPassOptions {
  readonly rpcUrl: string;
  readonly relay: Address;
  readonly authorityKey: Hex;
  readonly tickers: readonly string[];
  readonly fetch?: typeof fetch;
  readonly nowSeconds?: () => bigint;
}

/** One relay pass: verify the chain, read Phoenix, post every fresh mark. Returns the transaction hash, or null with nothing to post. */
export async function runStockPriceRelayPass(options: RelayPassOptions): Promise<{ hash: Hex | null; posted: number }> {
  const account = privateKeyToAccount(options.authorityKey);
  const transport = http(options.rpcUrl);
  const reader = createPublicClient({ transport });
  const chainId = await reader.getChainId();
  if (!RELAY_CHAIN_IDS.has(chainId)) throw new Error(`Refusing to relay prices on chain ${chainId}`);
  const response = await (options.fetch ?? fetch)(PHOENIX_STATS_URL, { signal: AbortSignal.timeout(8_000), redirect: 'error' });
  if (!response.ok) throw new Error('Phoenix stats unavailable');
  const now = options.nowSeconds?.() ?? BigInt(Math.floor(Date.now() / 1_000));
  const updates = phoenixRelayUpdates(await response.json(), options.tickers, now);
  if (updates.length === 0) return { hash: null, posted: 0 };
  const chain = { id: chainId, name: `chain-${chainId}`, nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: { default: { http: [options.rpcUrl] } } } as const;
  const writer = createWalletClient({ account, chain, transport });
  const hash = await writer.writeContract({ address: getAddress(options.relay), abi: PRICE_RELAY_ABI, functionName: 'post', args: [updates] });
  const receipt = await reader.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error('Price relay post reverted');
  return { hash, posted: updates.length };
}
