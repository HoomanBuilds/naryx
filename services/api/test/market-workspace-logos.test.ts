import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { createMarketWorkspace } from '../src/market-workspace.js';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

function route(responses: Record<string, unknown>) {
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    const key = Object.keys(responses).find((prefix) => url.startsWith(prefix));
    if (key === undefined || responses[key] instanceof Error) return new Response('down', { status: 503 });
    return new Response(JSON.stringify(responses[key]), { status: 200 });
  }) as typeof fetch;
}

const phoenix = [
  { symbol: 'NVDA', marketPubkey: 'nvda-market', metadata: { assetClass: 'equities', logoUri: 'https://phoenixcdn.trade/logos/NVDA/a.svg' } },
  { symbol: 'GOLD', marketPubkey: 'gold-market', metadata: { assetClass: 'commodities', logoUri: 'https://phoenixcdn.trade/logos/GOLD/b.svg' } },
  { symbol: 'EVIL', marketPubkey: 'evil-market', metadata: { logoUri: 'https://attacker.example/x.svg' } },
  { symbol: 'PLAIN', marketPubkey: 'plain-market', metadata: { logoUri: 'http://phoenixcdn.trade/x.svg' } },
];
const base = { tokens: [
  { contract_address: '0xb20000000000000000000078ee7ce2fE4908108C', symbol: 'NVDAc', name: 'NVIDIA', decimals: 8,
    icon_url: 'https://metadata.coinbase.com/equity_icons/nvda' },
  { contract_address: '0xb200000000000000000000000D3176ee4af1102d', symbol: 'RKTc', name: 'Rocket', decimals: 8,
    icon_url: 'https://metadata.coinbase.com/equity_icons/rkt' },
], next_page_token: null };
const xstocks = { page: { currentPage: 0, hasNextPage: false }, nodes: [
  { symbol: 'SPYx', name: 'SP500 xStock', underlyingSymbol: 'SPY', logo: 'https://xstocks-metadata.backed.fi/logos/tokens/SPYx.png', deployments: [] },
] };

test('logo directory keys every source by ticker, prefers the venue logo, and drops unlisted hosts', async () => {
  route({ 'https://perp-api.phoenix.trade': phoenix, 'https://api.coinbase.com': base, 'https://api.xstocks.fi': xstocks });
  const feed = await createMarketWorkspace(() => 1_000).logos();
  const bySymbol = new Map(feed.entries.map((entry) => [entry.symbol, entry]));
  assert.equal(bySymbol.get('NVDA')?.url, 'https://phoenixcdn.trade/logos/NVDA/a.svg');
  assert.equal(bySymbol.get('NVDA')?.source, 'Phoenix');
  assert.equal(bySymbol.get('NVDAC')?.source, 'Base Tokenized Stocks API');
  assert.equal(bySymbol.get('RKT')?.url, 'https://metadata.coinbase.com/equity_icons/rkt');
  assert.equal(bySymbol.get('SPY')?.url, 'https://xstocks-metadata.backed.fi/logos/tokens/SPYx.png');
  assert.equal(bySymbol.get('GOLD')?.source, 'Phoenix');
  assert.equal(bySymbol.has('EVIL'), false);
  assert.equal(bySymbol.has('PLAIN'), false);
});

test('logo directory survives one source failing and fails only when every source is down', async () => {
  route({ 'https://perp-api.phoenix.trade': new Error('down'), 'https://api.coinbase.com': base, 'https://api.xstocks.fi': new Error('down') });
  const feed = await createMarketWorkspace(() => 1_000).logos();
  assert.deepEqual(feed.entries.map((entry) => entry.symbol), ['NVDA', 'NVDAC', 'RKT', 'RKTC']);
  route({});
  await assert.rejects(createMarketWorkspace(() => 1_000).logos(), /Logo sources unavailable/);
});
