"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import type { WorkspaceHeadline, WorkspaceOutcomeMarket } from "@naryx/sdk";
import { useTerminal, type TerminalNotice } from "../shell/terminal-context";
import { useClientClock } from "../transaction-status";
import styles from "./market-workspace.module.css";

type Action = "event" | "spot" | "credit";
type Series = NonNullable<WorkspaceHeadline["releaseSeries"]>;
type Alert = { id: string; title: string; dueAtMs: number | null; askAtMostMicros: number | null; firedAtMs: number | null;
  eventId?: string; action?: Action; releaseSeries?: Series };
const KEY = "naryx.event-alerts.v1";
const CHANGE = "naryx-event-alerts-changed";
const EMPTY: readonly Alert[] = [];
const ALERT_LIMIT = 5;
const EVENT_ID = /^[A-Za-z0-9_:-]{1,128}$/;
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
      row !== null && typeof row === "object" && typeof row.id === "string" && EVENT_ID.test(row.id)
      && typeof row.title === "string" && row.title.length <= 240
      && (row.dueAtMs === null ? Number.isSafeInteger(row.askAtMostMicros) && row.askAtMostMicros > 0 && row.askAtMostMicros < 1_000_000
        : Number.isSafeInteger(row.dueAtMs) && row.dueAtMs > 0 && row.askAtMostMicros === null)
      && (row.firedAtMs === null || Number.isSafeInteger(row.firedAtMs))
      && (row.eventId === undefined || (typeof row.eventId === "string" && EVENT_ID.test(row.eventId)))
      && (row.action === undefined || row.action === "event" || row.action === "spot" || row.action === "credit")
      && (row.releaseSeries === undefined || (row.dueAtMs !== null && (row.releaseSeries === "cpi" || row.releaseSeries === "employment")))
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
    && row.askAtMostMicros === alert.askAtMostMicros && row.dueAtMs === alert.dueAtMs
    && row.releaseSeries === alert.releaseSeries && row.action === alert.action);
  if (!active) return false;
  write(rows.map((row) => row === active ? { ...row, firedAtMs: Date.now() } : row));
  return true;
}

export function EventAlertControls({ id, title, releaseAtMs, eventId, series }: { id: string; title: string; releaseAtMs: number | null; eventId: string; series?: Series }) {
  const alerts = useSyncExternalStore(subscribe, read, () => EMPTY);
  const [thresholdInput, setThreshold] = useState<string | null>(null);
  const alert = alerts.find((row) => row.id === id);
  const [actionInput, setAction] = useState<Action | null>(null);
  const [publicationInput, setOnPublication] = useState<boolean | null>(null);
  const threshold = thresholdInput ?? (alert?.askAtMostMicros ? String(alert.askAtMostMicros / 10_000) : "50");
  const action = actionInput ?? alert?.action ?? "event";
  const onPublication = publicationInput ?? alert?.releaseSeries !== undefined;
  const asks = releaseAtMs === null && /^(?:[1-9]|[1-9]\d)$/.test(threshold) ? Number(threshold) * 10_000 : null;
  const now = useClientClock();
  const canSave = releaseAtMs === null ? asks !== null : now !== null && releaseAtMs > now;
  return <form className={styles.predictControls} onSubmit={(event) => {
    event.preventDefault();
    if (canSave && (releaseAtMs === null || releaseAtMs > Date.now())) save({ id, eventId, action, title: title.slice(0, 240), dueAtMs: releaseAtMs, askAtMostMicros: asks, firedAtMs: null,
      ...(series && onPublication ? { releaseSeries: series } : {}) });
  }}>
    {releaseAtMs === null ? <label className={styles.field}>YES ask at or below (cents)
      <input inputMode="numeric" maxLength={2} value={threshold} onChange={(event) => setThreshold(event.target.value)} />
    </label> : null}
    {series ? <label className={styles.field}>Notify <select value={onPublication ? "publication" : "scheduled"} onChange={(event) => setOnPublication(event.target.value === "publication")}>
      <option value="scheduled">At scheduled time</option><option value="publication">When BLS publishes</option>
    </select></label> : null}
    <label className={styles.field}>Open from alert <select value={action} onChange={(event) => setAction(event.target.value as Action)}>
      <option value="event">Event details</option><option value="spot">Spot trade ticket</option><option value="credit">Credit and repayment</option>
    </select></label>
    <button type="submit" disabled={!canSave || (!alert && alerts.length >= ALERT_LIMIT)}>{alert ? "Update alert" : "Save alert"}</button>
    {alert ? <button type="button" onClick={() => write(read().filter((item) => item.id !== id))}>Remove</button> : null}
    <small>{alert ? alert.firedAtMs === null ? "Watching in this browser" : "Alert delivered" : `${alerts.length}/${ALERT_LIMIT} alerts used`}</small>
  </form>;
}

function actionLink(alert: Alert): NonNullable<TerminalNotice["link"]> {
  if (alert.action === "spot") return { href: "/markets?view=spot", label: "Review spot trade" };
  if (alert.action === "credit") return { href: "/portfolio#testnet-credit", label: "Review credit" };
  const params = alert.eventId ? new URLSearchParams({ event: alert.eventId,
    ...(alert.askAtMostMicros !== null ? { outcome: alert.id } : {}) }) : null;
  return { href: params ? `/events?${params}` : "/events", label: "Review event" };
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
        const publicationChecks = active.some((alert) => alert.releaseSeries && alert.dueAtMs !== null
          && Date.now() >= alert.dueAtMs && Date.now() <= alert.dueAtMs + 48 * 3_600_000);
        const publications = publicationChecks && publicApiBaseUrl ? fetch(`${publicApiBaseUrl.replace(/\/$/, "")}/v1/workspace/official-publications`, {
          cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8_000)]),
        }).then(async (response) => response.ok ? (await response.json() as { entries: WorkspaceHeadline[] }).entries : []).catch(() => []) : Promise.resolve([]);
        await Promise.allSettled(active.map(async (alert) => {
          if (alert.dueAtMs !== null) {
            if (Date.now() < alert.dueAtMs) return;
            if (alert.releaseSeries) {
              const due = alert.dueAtMs;
              const publication = (await publications).find((item) => item.releaseSeries === alert.releaseSeries
                && item.publishedAtMs !== null && item.publishedAtMs >= due - 15 * 60_000 && item.publishedAtMs <= due + 48 * 3_600_000);
              if (publication && !controller.signal.aborted && markFired(alert)) notify("info", `Published: ${publication.title}`, actionLink(alert));
            } else if (markFired(alert)) notify("info", `${alert.title} reached its scheduled release time.`, actionLink(alert));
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
            notify("info", `${alert.title} YES ask reached ${(market.buyYesMicros / 10_000).toFixed(2)} cents.`, actionLink(alert));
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
