"use client";

import Link from "next/link";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { WorkspaceOutcomeMarket } from "@naryx/sdk";
import styles from "./market-workspace.module.css";

type Action = "spot" | "credit" | "event";
type Trigger =
  | { readonly kind: "yes-ask"; readonly maxMicros: number }
  | { readonly kind: "release-time"; readonly dueAtMs: number };

type Authorization = Readonly<{
  id: string;
  eventId: string;
  outcomeId: string;
  title: string;
  trigger: Trigger;
  action: Action;
  maximumFeeMicros: number;
  deadlineMs: number;
  createdAtMs: number;
  revokedAtMs: number | null;
}>;

const KEY = "naryx.event-trigger-authorizations.v1";
const CHANGE = "naryx-event-trigger-authorizations";
const ID = /^[A-Za-z0-9_.:-]{1,128}$/;
const LIMIT = 20;
const EMPTY: readonly Authorization[] = Object.freeze([]);
let memory: string | null = null;
let cachedRaw: string | null | undefined;
let cached = EMPTY;

function read(): readonly Authorization[] {
  let raw = memory;
  try { raw = localStorage.getItem(KEY) ?? memory; } catch { /* Session copy still applies. */ }
  if (raw === cachedRaw) return cached;
  cachedRaw = raw;
  try {
    const rows: unknown = JSON.parse(raw ?? "[]");
    cached = Array.isArray(rows) ? Object.freeze(rows.flatMap((row): readonly Authorization[] => {
      if (row === null || typeof row !== "object" || Array.isArray(row)) return [];
      const candidate = row as Record<string, unknown>;
      if (typeof candidate.id !== "string" || !ID.test(candidate.id)
        || typeof candidate.eventId !== "string" || !ID.test(candidate.eventId)
        || typeof candidate.outcomeId !== "string" || !ID.test(candidate.outcomeId)
        || typeof candidate.title !== "string" || candidate.title.length > 240
        || typeof candidate.action !== "string" || !["spot", "credit", "event"].includes(candidate.action)
        || typeof candidate.maximumFeeMicros !== "number" || !Number.isSafeInteger(candidate.maximumFeeMicros) || candidate.maximumFeeMicros < 0
        || typeof candidate.deadlineMs !== "number" || !Number.isSafeInteger(candidate.deadlineMs)
        || typeof candidate.createdAtMs !== "number" || !Number.isSafeInteger(candidate.createdAtMs)
        || (candidate.revokedAtMs !== null && (typeof candidate.revokedAtMs !== "number" || !Number.isSafeInteger(candidate.revokedAtMs)))) return [];
      const trigger = candidate.trigger as Record<string, unknown> | null;
      if (trigger === null || typeof trigger !== "object") return [];
      const parsed: Trigger | null = trigger.kind === "yes-ask" && typeof trigger.maxMicros === "number"
          && Number.isSafeInteger(trigger.maxMicros) && trigger.maxMicros > 0 && trigger.maxMicros < 1_000_000
        ? { kind: "yes-ask", maxMicros: trigger.maxMicros }
        : trigger.kind === "release-time" && typeof trigger.dueAtMs === "number" && Number.isSafeInteger(trigger.dueAtMs) && trigger.dueAtMs > 0
          ? { kind: "release-time", dueAtMs: trigger.dueAtMs } : null;
      if (parsed === null) return [];
      return [Object.freeze({ id: candidate.id, eventId: candidate.eventId, outcomeId: candidate.outcomeId,
        title: candidate.title, trigger: parsed, action: candidate.action as Action,
        maximumFeeMicros: candidate.maximumFeeMicros, deadlineMs: candidate.deadlineMs,
        createdAtMs: candidate.createdAtMs, revokedAtMs: candidate.revokedAtMs as number | null })];
    }).slice(0, LIMIT)) : EMPTY;
  } catch { cached = EMPTY; }
  return cached;
}

function subscribe(notify: () => void) {
  window.addEventListener("storage", notify);
  window.addEventListener(CHANGE, notify);
  return () => { window.removeEventListener("storage", notify); window.removeEventListener(CHANGE, notify); };
}

function write(rows: readonly Authorization[]) {
  memory = JSON.stringify(rows.slice(0, LIMIT));
  try { localStorage.setItem(KEY, memory); } catch { /* Session copy still applies. */ }
  window.dispatchEvent(new Event(CHANGE));
}

function actionHref(action: Action, eventId: string, outcomeId: string) {
  const params = new URLSearchParams({ event: eventId, outcome: outcomeId });
  if (action === "spot") return "/markets?view=spot";
  if (action === "credit") return "/portfolio#testnet-credit";
  return `/events?${params.toString()}`;
}

const actionLabel: Record<Action, string> = { spot: "Spot ticket", credit: "Credit and repayment", event: "Event details" };
const money = (micros: number) => `$${(micros / 1_000_000).toLocaleString("en-US", { maximumFractionDigits: 4 })}`;

export function EventTriggerActions({ eventId, market, releaseAtMs }: { eventId: string; market: WorkspaceOutcomeMarket; releaseAtMs: number | null }) {
  const authorizations = useSyncExternalStore(subscribe, read, () => EMPTY);
  const [kind, setKind] = useState<Trigger["kind"]>(market.buyYesMicros !== null ? "yes-ask" : "release-time");
  const [ask, setAsk] = useState("50");
  const [action, setAction] = useState<Action>("event");
  const [fee, setFee] = useState("1");
  const [deadlineHours, setDeadlineHours] = useState("24");
  const [status, setStatus] = useState<string | null>(null);
  useEffect(() => { if (status === null) return; const timer = window.setTimeout(() => setStatus(null), 6_000); return () => window.clearTimeout(timer); }, [status]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const interval = window.setInterval(() => setNow(Date.now()), 15_000); return () => window.clearInterval(interval); }, []);

  const askMicros = /^(?:[1-9]|[1-9]\d)$/.test(ask) ? Number(ask) * 10_000 : null;
  const feeMicros = /^(?:0|[1-9]\d{0,4})$/.test(fee) ? Number(fee) * 10_000 : null;
  const hours = /^[1-9]\d{0,2}$/.test(deadlineHours) ? Number(deadlineHours) : null;
  const trigger: Trigger | null = kind === "yes-ask" && askMicros !== null ? { kind: "yes-ask", maxMicros: askMicros }
    : kind === "release-time" && releaseAtMs !== null ? { kind: "release-time", dueAtMs: releaseAtMs } : null;
  const valid = trigger !== null && feeMicros !== null && hours !== null && authorizations.length < LIMIT;

  const stale = kind === "yes-ask" && market.buyYesMicros !== null && askMicros !== null && market.buyYesMicros <= askMicros;
  const expired = trigger !== null && trigger.kind === "release-time" && now >= trigger.dueAtMs;
  const id = `${eventId}:${market.id}:${kind}`;

  return <details className={styles.rules}>
    <summary>Authorize a bounded event response</summary>
    <p>Create a scoped, revocable response that names the exact outcome, trigger, fee cap, and deadline. This terminal authors and reviews the authorization; submitting it to a keeper is not wired, so the linked ticket always requires a separate wallet signature.</p>
    <form className={styles.predictControls} onSubmit={(event) => {
      event.preventDefault();
      if (!valid || trigger === null || feeMicros === null || hours === null) return;
      write([Object.freeze({ id, eventId, outcomeId: market.id, title: market.title.slice(0, 240), trigger, action,
        maximumFeeMicros: feeMicros, deadlineMs: Date.now() + hours * 3_600_000, createdAtMs: Date.now(), revokedAtMs: null }),
        ...authorizations.filter((row) => row.id !== id)]);
      setStatus("Authorization saved in this browser.");
    }}>
      <label className={styles.field}>Trigger <select value={kind} onChange={(e) => setKind(e.target.value === "release-time" ? "release-time" : "yes-ask")}>
        <option value="yes-ask" disabled={market.buyYesMicros === null}>YES ask at or below</option>
        <option value="release-time" disabled={releaseAtMs === null}>Scheduled release time</option>
      </select></label>
      {kind === "yes-ask" ? <label className={styles.field}>YES ask (cents) <input inputMode="numeric" maxLength={2} value={ask} onChange={(e) => setAsk(e.target.value)} aria-invalid={askMicros === null} /></label> : null}
      {kind === "release-time" ? <p className={styles.caption}>Triggers no earlier than {new Date(releaseAtMs ?? 0).toLocaleString()}.</p> : null}
      <label className={styles.field}>On trigger, open <select value={action} onChange={(e) => setAction(e.target.value as Action)}>
        {(["event", "spot", "credit"] as const).map((value) => <option key={value} value={value}>{actionLabel[value]}</option>)}
      </select></label>
      <label className={styles.field}>Maximum fee (USD) <input inputMode="decimal" maxLength={6} value={fee} onChange={(e) => setFee(e.target.value)} aria-invalid={feeMicros === null} /></label>
      <label className={styles.field}>Expires in (hours) <input inputMode="numeric" maxLength={3} value={deadlineHours} onChange={(e) => setDeadlineHours(e.target.value)} aria-invalid={hours === null} /></label>
      <button type="submit" disabled={!valid}>Save authorization</button>
    </form>
    {status ? <p className={styles.caption} role="status">{status}</p> : null}
    {stale ? <p className={styles.notice}>The current YES ask already satisfies this threshold. Review fresh terms before relying on a trigger.</p> : null}
    {expired ? <p className={styles.notice}>The scheduled release time has passed. A trigger can no longer open a pre-release action.</p> : null}
    {authorizations.length > 0 ? <div className={styles.scroll}><table className={styles.table}>
      <thead><tr><th>Outcome</th><th>Trigger</th><th>Opens</th><th>Fee cap</th><th>Status</th><th aria-label="Revoke" /></tr></thead>
      <tbody>{authorizations.map((row) => {
        const rowStale = row.trigger.kind === "yes-ask" && market.buyYesMicros !== null && market.buyYesMicros <= row.trigger.maxMicros;
        const rowExpired = now >= row.deadlineMs || (row.trigger.kind === "release-time" && now >= row.trigger.dueAtMs);
        return <tr key={row.id}>
          <td title={row.id}>{row.title}</td>
          <td>{row.trigger.kind === "yes-ask" ? `YES <= ${money(row.trigger.maxMicros)}` : `At ${new Date(row.trigger.dueAtMs).toLocaleString()}`}</td>
          <td>{actionLabel[row.action]}</td><td>{money(row.maximumFeeMicros)}</td>
          <td><span className={row.revokedAtMs !== null || rowExpired ? styles.pillWarn : rowStale ? styles.pillBad : styles.pillOk}>
            {row.revokedAtMs !== null ? "Revoked" : rowExpired ? "Expired" : rowStale ? "Trigger met" : "Armed"}</span></td>
          <td><Link className={styles.ghost} href={actionHref(row.action, row.eventId, row.outcomeId)}>Review</Link>
            {row.revokedAtMs === null ? <button type="button" className={styles.ghost} onClick={() => write(authorizations.map((entry) => entry.id === row.id ? { ...entry, revokedAtMs: Date.now() } : entry))}>Revoke</button> : null}</td>
        </tr>;
      })}</tbody>
    </table></div> : <p className={styles.caption}>No event response authorizations saved in this browser.</p>}
  </details>;
}
