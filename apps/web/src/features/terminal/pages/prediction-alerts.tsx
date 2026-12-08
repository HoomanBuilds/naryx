"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import type { WorkspaceOutcomeMarket } from "@naryx/sdk";
import { useTerminal } from "../shell/terminal-context";
import styles from "./market-workspace.module.css";

type Alert = { id: string; title: string; dueAtMs: number | null; askAtMostMicros: number | null; firedAtMs: number | null };
const KEY = "naryx.event-alerts.v1";
const CHANGE = "naryx-event-alerts-changed";
const EMPTY: readonly Alert[] = [];
const ALERT_LIMIT = 5;
let remembered: string | null = null;
let cachedRaw: string | null | undefined;
let cached: readonly Alert[] = EMPTY;

function read(): readonly Alert[] {
  let raw = remembered;
  try { raw = localStorage.getItem(KEY) ?? remembered; } catch { /* Use the in-session copy. */ }
  if (raw === cachedRaw) return cached;
  cachedRaw = raw;
  try {
    const rows: unknown = JSON.parse(raw ?? "[]");
    cached = Array.isArray(rows) ? rows.filter((row): row is Alert => (
      row !== null && typeof row === "object" && typeof row.id === "string" && /^[A-Za-z0-9_:-]{1,128}$/.test(row.id)
      && typeof row.title === "string" && row.title.length <= 240
      && (row.dueAtMs === null ? Number.isSafeInteger(row.askAtMostMicros) && row.askAtMostMicros > 0 && row.askAtMostMicros < 1_000_000
        : Number.isSafeInteger(row.dueAtMs) && row.dueAtMs > 0 && row.askAtMostMicros === null)
      && (row.firedAtMs === null || Number.isSafeInteger(row.firedAtMs))
    )).slice(0, ALERT_LIMIT) : EMPTY;
  } catch { cached = EMPTY; }
  return cached;
}

function subscribe(change: () => void) {
  window.addEventListener("storage", change);
  window.addEventListener(CHANGE, change);
  return () => { window.removeEventListener("storage", change); window.removeEventListener(CHANGE, change); };
}

function write(rows: readonly Alert[]) {
  remembered = JSON.stringify(rows);
  try { localStorage.setItem(KEY, remembered); } catch { /* Use the in-session copy. */ }
  window.dispatchEvent(new Event(CHANGE));
}

function save(alert: Alert) {
  const rows = read().filter((row) => row.id !== alert.id);
  if (rows.length >= ALERT_LIMIT) return false;
  write([...rows, alert]);
  return true;
}

function markFired(alert: Alert) {
  const rows = read();
  const active = rows.find((row) => row.id === alert.id && row.firedAtMs === null
    && row.askAtMostMicros === alert.askAtMostMicros && row.dueAtMs === alert.dueAtMs);
  if (!active) return false;
  write(rows.map((row) => row === active ? { ...row, firedAtMs: Date.now() } : row));
  return true;
}

export function EventAlertControls({ id, title, releaseAtMs }: { id: string; title: string; releaseAtMs: number | null }) {
  const alerts = useSyncExternalStore(subscribe, read, () => EMPTY);
  const [threshold, setThreshold] = useState("50");
  const alert = alerts.find((row) => row.id === id);
  const asks = releaseAtMs === null && /^(?:[1-9]|[1-9]\d)$/.test(threshold) ? Number(threshold) * 10_000 : null;
  const canSave = releaseAtMs === null ? asks !== null : releaseAtMs > Date.now();
  return <form className={styles.predictControls} onSubmit={(event) => {
    event.preventDefault();
    if (canSave) save({ id, title: title.slice(0, 240), dueAtMs: releaseAtMs, askAtMostMicros: asks, firedAtMs: null });
  }}>
    {releaseAtMs === null ? <label className={styles.field}>YES ask at or below (cents)
      <input inputMode="numeric" maxLength={2} value={threshold} onChange={(event) => setThreshold(event.target.value)} />
    </label> : null}
    <button type="submit" disabled={!canSave || (!alert && alerts.length >= ALERT_LIMIT)}>{alert ? "Update alert" : releaseAtMs ? "Alert at release time" : "Set price alert"}</button>
    {alert ? <button type="button" onClick={() => write(read().filter((item) => item.id !== id))}>Remove</button> : null}
    <small>{alert ? alert.firedAtMs === null ? "Watching in this browser" : "Alert delivered" : `${alerts.length}/${ALERT_LIMIT} alerts used`}</small>
  </form>;
}

export function EventAlertWatch() {
  const { publicApiBaseUrl, notify } = useTerminal();
  const alerts = useSyncExternalStore(subscribe, read, () => EMPTY);
  useEffect(() => {
    const active = alerts.filter((alert) => alert.firedAtMs === null);
    if (active.length === 0) return;
    const controller = new AbortController();
    let running = false;
    async function poll() {
      if (running || controller.signal.aborted || document.visibilityState !== "visible") return;
      running = true;
      try {
        await Promise.allSettled(active.map(async (alert) => {
          if (alert.dueAtMs !== null) {
            if (Date.now() >= alert.dueAtMs && markFired(alert)) notify("info", `${alert.title} reached its scheduled release time.`);
            return;
          }
          if (!publicApiBaseUrl || alert.askAtMostMicros === null) return;
          const response = await fetch(`${publicApiBaseUrl.replace(/\/$/, "")}/v1/workspace/markets/${encodeURIComponent(alert.id)}`, {
            cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8_000)]),
          });
          if (!response.ok || controller.signal.aborted) return;
          const { market } = await response.json() as { market?: WorkspaceOutcomeMarket };
          if (market?.id === alert.id && market.status === "open" && typeof market.buyYesMicros === "number"
            && market.buyYesMicros <= alert.askAtMostMicros && !controller.signal.aborted && markFired(alert)) {
            notify("info", `${alert.title} YES ask reached ${(market.buyYesMicros / 10_000).toFixed(2)} cents.`);
          }
        }));
      } finally { running = false; }
    }
    void poll();
    const timer = window.setInterval(() => void poll(), 30_000);
    document.addEventListener("visibilitychange", poll);
    return () => { controller.abort(); window.clearInterval(timer); document.removeEventListener("visibilitychange", poll); };
  }, [alerts, notify, publicApiBaseUrl]);
  return null;
}
