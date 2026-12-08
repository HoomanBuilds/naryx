import type { WorkspaceOutcomeDepth, WorkspaceOutcomeMarket } from '@naryx/protocol-types';
import { openDurableDatabase } from './durable-sqlite.js';

const MINUTE_MS = 60_000;
const MAX_SNAPSHOT_AGE_MS = 30 * MINUTE_MS;
const HISTORY_MS = 7 * 24 * 60 * MINUTE_MS;
const MAX_REPLAY_TIMES = 120;
const SCHEMA = `
CREATE TABLE IF NOT EXISTS outcome_book_observations (
  market_id TEXT NOT NULL,
  minute INTEGER NOT NULL,
  at_ms INTEGER NOT NULL,
  snapshot TEXT NOT NULL,
  PRIMARY KEY (market_id, minute)
) STRICT;
CREATE INDEX IF NOT EXISTS outcome_book_market_time ON outcome_book_observations (market_id, at_ms);
CREATE INDEX IF NOT EXISTS outcome_book_time ON outcome_book_observations (at_ms);
`;

export type EventBookSnapshot = {
  observedAtMs: number;
  market: Pick<WorkspaceOutcomeMarket, 'provider' | 'buyYesMicros' | 'sellYesMicros' | 'buyNoMicros' | 'sellNoMicros'>;
  depth: WorkspaceOutcomeDepth;
};

export interface EventBookHistory {
  record(marketId: string, snapshot: EventBookSnapshot): void;
  atOrBefore(marketId: string, atMs: number): EventBookSnapshot | null;
  timesThrough(marketId: string, atMs: number): number[];
}

export function memoryEventBookHistory(): EventBookHistory {
  const samples = new Map<string, EventBookSnapshot[]>();
  return {
    record(marketId, snapshot) {
      const rows = samples.get(marketId) ?? [];
      const minute = Math.floor(snapshot.observedAtMs / MINUTE_MS);
      const previous = rows.at(-1);
      if (previous && minute <= Math.floor(previous.observedAtMs / MINUTE_MS)) return;
      rows.push(snapshot);
      if (rows.length > 240) rows.shift();
      samples.delete(marketId);
      samples.set(marketId, rows);
      if (samples.size > 128) samples.delete(samples.keys().next().value!);
    },
    atOrBefore(marketId, atMs) {
      const rows = samples.get(marketId) ?? [];
      for (let index = rows.length - 1; index >= 0; index -= 1) {
        const row = rows[index]!;
        if (row.observedAtMs < atMs - MAX_SNAPSHOT_AGE_MS) break;
        if (row.observedAtMs <= atMs) return row;
      }
      return null;
    },
    timesThrough(marketId, atMs) {
      return (samples.get(marketId) ?? []).filter((row) => row.observedAtMs >= atMs - HISTORY_MS && row.observedAtMs <= atMs)
        .slice(-MAX_REPLAY_TIMES).reverse().map((row) => row.observedAtMs);
    },
  };
}

export function openEventBookHistory(path: string): EventBookHistory & { close(): void } {
  const db = openDurableDatabase(path, SCHEMA, (code, message) => new Error(`${code}: ${message}`));
  const write = db.prepare('INSERT OR IGNORE INTO outcome_book_observations (market_id, minute, at_ms, snapshot) VALUES (?, ?, ?, ?)');
  const read = db.prepare<[string, number, number], { snapshot: string }>(`SELECT snapshot FROM outcome_book_observations
    WHERE market_id = ? AND at_ms BETWEEN ? AND ? ORDER BY at_ms DESC LIMIT 1`);
  const readTimes = db.prepare<[string, number, number, number], { at_ms: number }>(`SELECT at_ms FROM outcome_book_observations
    WHERE market_id = ? AND at_ms BETWEEN ? AND ? ORDER BY at_ms DESC LIMIT ?`);
  const prune = db.transaction((now: number) => {
    db.prepare('DELETE FROM outcome_book_observations WHERE at_ms < ?').run(now - HISTORY_MS);
    db.prepare(`DELETE FROM outcome_book_observations WHERE rowid IN (
      SELECT rowid FROM outcome_book_observations ORDER BY at_ms DESC LIMIT -1 OFFSET 100000
    )`).run();
  });
  let lastPrune = 0;
  return {
    record(marketId, snapshot) {
      const now = snapshot.observedAtMs;
      write.run(marketId, Math.floor(now / MINUTE_MS), now, JSON.stringify(snapshot));
      if (now - lastPrune >= 60 * MINUTE_MS) { prune(now); lastPrune = now; }
    },
    atOrBefore(marketId, atMs) {
      const result = read.get(marketId, atMs - MAX_SNAPSHOT_AGE_MS, atMs);
      return result ? JSON.parse(result.snapshot) as EventBookSnapshot : null;
    },
    timesThrough(marketId, atMs) {
      return readTimes.all(marketId, atMs - HISTORY_MS, atMs, MAX_REPLAY_TIMES).map((row) => row.at_ms);
    },
    close() { db.close(); },
  };
}
