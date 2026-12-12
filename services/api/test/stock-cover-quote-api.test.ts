import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createPublicApiHandler, SqlitePackageExchangeStore } from "../src/index.js";
import { CLASS_SUPPORT, NOW, SERIES_SUPPORT } from "./exchange-fixtures.js";

test("GET /v1/stocks/cover-quote validates before reading the chain and answers 503 when unconfigured or unreachable", async () => {
  const dir = mkdtempSync(join(tmpdir(), "naryx-cover-quote-"));
  const store = new SqlitePackageExchangeStore(join(dir, "exchange.sqlite"), { seriesSupport: SERIES_SUPPORT, executionClassSupport: CLASS_SUPPORT });
  const base = { exchange: store, nowValue: () => NOW, clockMs: () => 1_797_000_000_000, rateLimit: { windowMs: 60_000, maxRequests: 1_000 } };
  const configured = createPublicApiHandler({ ...base, stockCover: { chainId: 31_337, rpcUrl: "http://127.0.0.1:1",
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
  const query = new URLSearchParams({ buyer: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8", ticker: "NVDA", direction: "down",
    levelE8: "9000000000", payoutAtoms: "100000000", horizonSeconds: "3600" });
  const get = (path: string) => fetch(`http://127.0.0.1:${port}${path}`);
  try {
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
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
