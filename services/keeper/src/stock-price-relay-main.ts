import { lstatSync, readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { createPublicClient, getAddress, http, keccak256, type Hex } from 'viem';
import { baseSepolia } from 'viem/chains';
import { runStockPriceRelayPass } from './stock-price-relay.js';

function readFile(path: string | undefined, maximumBytes: number): string {
  if (path === undefined || !isAbsolute(path)) throw new Error('Stock relay requires an absolute file path');
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size > maximumBytes) throw new Error('Stock relay file is invalid');
  return readFileSync(path, 'utf8');
}

try {
  if (process.env.NARYX_STOCK_RELAY_ENABLED !== 'true') throw new Error('Stock relay writes are disabled');
  const rpcUrl = process.env.NARYX_STOCK_RPC_URL;
  const maximumFee = process.env.NARYX_STOCK_RELAY_MAX_FEE_WEI ?? '';
  if (!rpcUrl || !/^https:\/\//.test(rpcUrl) || !/^[1-9][0-9]{0,13}$/.test(maximumFee)) {
    throw new Error('Stock relay RPC or fee limit is invalid');
  }
  const release = JSON.parse(readFile(process.env.NARYX_STOCK_RELEASE_FILE, 16384));
  const key = readFile(process.env.NARYX_STOCK_RELAY_KEY_FILE, 128).trim();
  if (release.chainId !== baseSepolia.id || typeof release.tokens !== 'object' || release.tokens === null
    || !/^0x[0-9a-fA-F]{64}$/.test(key) || !/^0x[0-9a-fA-F]{64}$/.test(release.relayRuntimeCodeHash)) {
    throw new Error('Stock relay manifest or key is invalid');
  }
  const tickers = Object.keys(release.tokens);
  if (tickers.length === 0 || tickers.length > 12 || tickers.some(ticker => !/^[A-Z0-9]{1,31}$/.test(ticker))) {
    throw new Error('Stock relay tickers are invalid');
  }
  const reader = createPublicClient({ chain: baseSepolia, transport: http(rpcUrl, { timeout: 10_000 }) });
  const relay = getAddress(release.priceRelay);
  if (await reader.getChainId() !== baseSepolia.id
    || keccak256(await reader.getCode({ address: relay }) ?? '0x') !== release.relayRuntimeCodeHash) {
    throw new Error('Stock relay chain or runtime bytecode differs from the release');
  }
  const result = await runStockPriceRelayPass({ rpcUrl, relay, authorityKey: key as Hex, tickers, maxBaseFeeWei: BigInt(maximumFee) });
  process.stdout.write(`Stock relay posted ${result.posted} marks${result.hash ? ` in ${result.hash}` : ''}.\n`);
} catch (error) {
  const message = (error instanceof Error ? error.message.split('\n', 1)[0]! : 'Unknown stock relay error')
    .replace(/https?:\/\/\S+/g, '[RPC URL]');
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
}
