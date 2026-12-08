"use client";

import { useSyncExternalStore } from "react";
import type { WorkspaceEvent } from "@naryx/sdk";

type SavedEvent = { id: string; title: string | null; dateMs: number | null };
const KEY = "naryx.events.watchlist.v1";
const LEGACY = "naryx.terminal.event.watch.";
const CHANGE = "naryx-events-watchlist";
const ID = /^[A-Za-z0-9_:-]{1,128}$/;
export const MAX_WATCHED_EVENTS = 100;
const EMPTY: readonly SavedEvent[] = [];
let memory: string | null = null;
let cachedRaw: string | null | undefined;
let cachedList = EMPTY;

function read(): readonly SavedEvent[] {
  let raw = memory;
  try { raw = memory ?? localStorage.getItem(KEY); } catch { /* The memory copy works without storage. */ }
  if (raw === cachedRaw) return cachedList;
  cachedRaw = raw;
  const saved = new Map<string, SavedEvent>();
  try {
    const rows: unknown = JSON.parse(raw ?? "[]");
    if (Array.isArray(rows)) for (const row of rows.slice(0, MAX_WATCHED_EVENTS)) {
      if (typeof row?.id !== "string" || !ID.test(row.id) || saved.has(row.id)) continue;
      saved.set(row.id, { id: row.id, title: typeof row.title === "string" ? row.title.slice(0, 240) : null,
        dateMs: Number.isSafeInteger(row.dateMs) && row.dateMs > 0 ? row.dateMs : null });
    }
    if (raw === null) for (let index = 0; index < localStorage.length && saved.size < MAX_WATCHED_EVENTS; index += 1) {
      const key = localStorage.key(index);
      if (!key?.startsWith(LEGACY) || localStorage.getItem(key) !== "1") continue;
      const id = key.slice(LEGACY.length);
      if (ID.test(id)) saved.set(id, { id, title: null, dateMs: null });
    }
  } catch { /* Preserve the entries parsed before storage became unavailable. */ }
  cachedList = [...saved.values()];
  return cachedList;
}

function subscribe(notify: () => void) {
  function onStorage(event: StorageEvent) {
    if (event.key === null || event.key === KEY) { memory = null; notify(); }
  }
  window.addEventListener("storage", onStorage);
  window.addEventListener(CHANGE, notify);
  return () => { window.removeEventListener("storage", onStorage); window.removeEventListener(CHANGE, notify); };
}

export function useEventWatchlist() {
  return useSyncExternalStore(subscribe, read, () => EMPTY);
}

export function updateEventWatchlist(item: WorkspaceEvent | string) {
  const list = read();
  const id = typeof item === "string" ? item : item.id;
  if (!ID.test(id)) return;
  let next: readonly SavedEvent[];
  if (list.some((row) => row.id === id)) next = list.filter((row) => row.id !== id);
  else {
    if (typeof item === "string" || list.length >= MAX_WATCHED_EVENTS) return;
    next = [{ id, title: item.title.slice(0, 240), dateMs: item.releaseAtMs ?? item.closeAtMs }, ...list];
  }
  memory = JSON.stringify(next);
  try { localStorage.setItem(KEY, memory); } catch { /* Keep the session's saved events. */ }
  window.dispatchEvent(new Event(CHANGE));
}
