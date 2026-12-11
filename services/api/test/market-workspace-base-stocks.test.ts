import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { createMarketWorkspace } from '../src/market-workspace.js';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

function serve(pages: readonly unknown[]) {
  const requested: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    requested.push(url);
    const body = pages[requested.length - 1];
    if (body === undefined) throw new Error(`unexpected request ${url}`);
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
  return requested;
}

const nvda = {
  contract_address: '0xb20000000000000000000078ee7ce2fE4908108C', symbol: 'NVDAc', name: 'NVIDIA Corporation', decimals: 8,
  multiplier: 1.0005379395763694, total_supply: 1630, nav_price: 181.25, nav_price_updated_at: '2026-12-11T10:00:00Z',
  isin: 'US67066G1040', paused_features: null,
};

test('Base stocks feed pages to completion and keeps only valid B20 rows', async () => {
  const requested = serve([
    { tokens: [nvda, { ...nvda, symbol: 'BADc', contract_address: '0x1234' }], next_page_token: 'p2' },
    { tokens: [{ ...nvda, contract_address: '0xb200000000000000000000000D3176ee4af1102d', symbol: 'RKTc', name: 'Rocket',
      paused_features: [1, 'x'], multiplier: 'not-a-number' }], next_page_token: null },
  ]);
  const feed = await createMarketWorkspace(() => 1_000).baseStocks();
  assert.equal(requested.length, 2);
  assert.match(requested[1]!, /page_token=p2/);
  assert.equal(feed.complete, true);
  assert.deepEqual(feed.entries.map((entry) => entry.symbol), ['NVDAc', 'RKTc']);
  const [first, second] = feed.entries;
  assert.equal(first!.underlyingSymbol, 'NVDA');
  assert.equal(first!.multiplier, '1.0005379395763694');
  assert.equal(first!.navPriceUpdatedAtMs, Date.parse('2026-12-11T10:00:00Z'));
  assert.equal(first!.issuerHalted, false);
  assert.deepEqual(first!.deployments, [{ network: 'Base', address: nvda.contract_address }]);
  assert.equal(second!.issuerHalted, true);
  assert.deepEqual(second!.pausedFeatures, [1]);
  assert.equal(second!.multiplier, null);
});

test('Base stocks feed fails closed on a stalled page token or a missing token list', async () => {
  serve([{ tokens: [nvda], next_page_token: 'same' }, { tokens: [nvda], next_page_token: 'same' }]);
  await assert.rejects(createMarketWorkspace(() => 1_000).baseStocks(), /pagination did not advance/);
  serve([{ data: [] }]);
  await assert.rejects(createMarketWorkspace(() => 1_000).baseStocks(), /unavailable/);
});
