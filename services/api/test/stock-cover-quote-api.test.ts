import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { decodeFunctionData, encodeFunctionResult, parseAbi, type Hex } from "viem";
import { createPublicApiHandler, SqlitePackageExchangeStore } from "../src/index.js";
import { CLASS_SUPPORT, NOW, SERIES_SUPPORT } from "./exchange-fixtures.js";

const clockMs = 1_797_000_000_000;
const query = new URLSearchParams({ buyer: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8", ticker: "NVDA", direction: "down",
  levelE8: "9000000000", payoutAtoms: "100000000", horizonSeconds: "86400" });
const relayAbi = parseAbi([
  "function peek(bytes32 symbol) view returns (uint256 priceE8, uint256 publishTime)",
  "function extremes(bytes32 symbol, uint256 fromHour, uint256 toHour) view returns (uint256 lowE8, uint256 highE8, uint256 posts)",
]);

async function withCoverApi(rpcUrl: string, run: (get: (path: string) => Promise<Response>) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), "naryx-cover-quote-"));
  const store = new SqlitePackageExchangeStore(join(dir, "exchange.sqlite"), { seriesSupport: SERIES_SUPPORT, executionClassSupport: CLASS_SUPPORT });
  const base = { exchange: store, nowValue: () => NOW, clockMs: () => clockMs, rateLimit: { windowMs: 60_000, maxRequests: 1_000 } };
  const configured = createPublicApiHandler({ ...base, stockCover: { chainId: 31_337, rpcUrl,
    cover: "0x5FbDB2315678afecb367f032d93F642f64180aa3", relay: "0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512",
    quoterKey: "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" } });
  const bare = createPublicApiHandler(base);
  const server = createServer((request, response) => {
    const unconfigured = request.url?.startsWith("/bare") === true;
    if (unconfigured) request.url = (request.url as string).slice("/bare".length);
    if (!(unconfigured ? bare : configured)(request, response)) { response.statusCode = 418; response.end(); }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const get = (path: string) => fetch(`http://127.0.0.1:${port}${path}`);
  try {
    await run(get);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test("GET /v1/stocks/cover-quote validates before reading the chain and answers 503 when unconfigured or unreachable", async () => {
  await withCoverApi("http://127.0.0.1:1", async (get) => {
    const unconfigured = await get(`/bare/v1/stocks/cover-quote?${query}`);
    assert.equal(unconfigured.status, 503);
    assert.match(await unconfigured.text(), /COVER_QUOTER_UNAVAILABLE/);
    const invalid = await get(`/v1/stocks/cover-quote?${new URLSearchParams({ ...Object.fromEntries(query), direction: "sideways" })}`);
    assert.equal(invalid.status, 400);
    assert.match(await invalid.text(), /INVALID_REQUEST/);
    assert.equal((await get(`/v1/stocks/cover-quote?${query}&extra=1`)).status, 400);
    const unreachable = await get(`/v1/stocks/cover-quote?${query}`);
    assert.equal(unreachable.status, 503);
    assert.match(await unreachable.text(), /could not read the chain/);
  });
});

test("stock cover quotes return exact signed amounts alongside fractional volatility", async (t) => {
  const localFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname === "127.0.0.1") return localFetch(input, init);
    if (url.hostname === "stock-qa.invalid") {
      const { id, params } = JSON.parse(String(init?.body)) as { id: number; params: [{ data: Hex }] };
      const { functionName } = decodeFunctionData({ abi: relayAbi, data: params[0].data });
      const result = functionName === "peek"
        ? encodeFunctionResult({ abi: relayAbi, functionName, result: [10_000_000_000n, BigInt(clockMs / 1_000)] })
        : encodeFunctionResult({ abi: relayAbi, functionName, result: [0n, 0n, 0n] });
      return Response.json({ jsonrpc: "2.0", id, result });
    }
    assert.equal(url.origin, "https://perp-api.phoenix.trade");
    if (url.pathname === "/v1/view/exchange/markets") {
      return Response.json([{ symbol: "NVDA", marketPubkey: "nvda-market" }]);
    }
    if (url.pathname === "/v1/candles_v2/NVDA") {
      const bars = Array.from({ length: 48 }, (_, index) => {
        const close = 100 * (1 + 0.01 * Math.sin(index));
        return { time: clockMs - (48 - index) * 3_600_000, open: close, high: close, low: close, close, isFinal: true };
      });
      return Response.json({ bars });
    }
    assert.equal(url.pathname, "/v1/view/orderbook/NVDA");
    return Response.json({ slot: 10, bids: [], asks: [] });
  });

  await withCoverApi("https://stock-qa.invalid", async (get) => {
    const response = await get(`/v1/stocks/cover-quote?${query}`);
    const body = await response.json() as { quote: { payoutAtoms: string; premiumAtoms: string }; signature: string; volatility: number };
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.equal(body.quote.payoutAtoms, "100000000");
    assert.match(body.quote.premiumAtoms, /^[1-9][0-9]*$/);
    assert.match(body.signature, /^0x[0-9a-f]{130}$/i);
    assert.ok(body.volatility > 0 && !Number.isInteger(body.volatility));
  });
});
