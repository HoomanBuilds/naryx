import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { createMarketWorkspace } from '../src/market-workspace.js';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

test('option underlyings keep only currencies with listed options and well-formed prices', async () => {
  let body = '';
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    body = String(init?.body);
    return new Response(JSON.stringify({ result: [
      { currency: 'BTC', spot_price: '91000.5', spot_price_24h: '90000', option: { name: 'BTC-OPTION' } },
      { currency: 'NVDA', spot_price: '1e5', spot_price_24h: null, option: {} },
      { currency: 'DOGE', spot_price: '0.1', option: null },
      { currency: 'bad name', option: {} },
    ] }));
  }) as typeof fetch;
  const feed = await createMarketWorkspace(() => 5).optionUnderlyings();
  assert.equal(body, '{}');
  assert.deepEqual(feed.entries, [
    { currency: 'BTC', spotPrice: '91000.5', spotPrice24h: '90000' },
    { currency: 'NVDA', spotPrice: null, spotPrice24h: null },
  ]);
  globalThis.fetch = (async () => new Response(JSON.stringify({ error: 'x' }))) as typeof fetch;
  await assert.rejects(createMarketWorkspace(() => 5).optionUnderlyings(), /Derive currencies unavailable/);
});
