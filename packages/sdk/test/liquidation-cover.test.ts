import assert from "node:assert/strict";
import test from "node:test";
import {
  coverClearsLiquidation,
  coverLiquidationPrice,
  isCoverLiquidatable,
  type CoverPosition,
} from "../src/liquidation-cover.js";

const E = 100n * 100_000_000n;
const USDC = 1_000_000n;
const E8 = 100_000_000n;

function long(leverageBps: bigint): CoverPosition {
  return {
    direction: "up",
    marginAtoms: 10n * USDC,
    notionalAtoms: (10n * USDC * leverageBps) / 10_000n,
    entryPriceE8: E,
    maintenanceBps: 250n,
  };
}

function short(leverageBps: bigint): CoverPosition {
  return { ...long(leverageBps), direction: "down" };
}

test("long liquidation check matches the venue math and floors against the trader", () => {
  const position = long(100_000n);
  assert.equal(coverClearsLiquidation(position, 93n * E8), true);
  assert.equal(coverClearsLiquidation(position, 92n * E8 + 50_000_000n + 99n), true);
  assert.equal(coverClearsLiquidation(position, 92n * E8 + 50_000_000n + 98n), false);
  assert.equal(coverClearsLiquidation(position, E), false);
  assert.equal(isCoverLiquidatable(position, 92n * E8), true);
});

test("short liquidation check is the mirror", () => {
  const position = short(100_000n);
  assert.equal(coverClearsLiquidation(position, 107n * E8), true);
  assert.equal(coverClearsLiquidation(position, 108n * E8), false);
  assert.equal(coverClearsLiquidation(position, E), false);
});

test("display liquidation price sits at the textbook boundary", () => {
  const position = long(100_000n);
  const liq = coverLiquidationPrice(position);
  assert.equal(liq, 92n * E8 + 50_000_000n);
});

test("grid: whenever the check passes, no price above the level liquidates first", () => {
  for (const lev of [20_000n, 50_000n, 100_000n, 150_000n, 200_000n]) {
    const position = long(lev);
    for (let level = E - 20n * E8; level < E; level += E8) {
      if (!coverClearsLiquidation(position, level)) continue;
      for (let mark = level + 1n; mark <= E; mark += E8 / 10n) {
        assert.equal(isCoverLiquidatable(position, mark), false,
          `lev ${lev} level ${level} mark ${mark} liquidated before the hedge level`);
      }
    }
  }
});
