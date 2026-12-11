"use client";

import { useEffect, useState } from "react";

type Resource<T> = { key: string; data: T | null; error: string | null };

export function useMarketWorkspace<T>(base: string | null, path: string | null, refreshMs: number, timeoutMs = 10_000) {
  const key = base && path ? `${base.replace(/\/$/, "")}${path}` : null;
  const [result, setResult] = useState<Resource<T> | null>(null);

  useEffect(() => {
    if (key === null) return;
    const controller = new AbortController();
    let pending = false;
    async function load() {
      if (pending || controller.signal.aborted || key === null) return;
      pending = true;
      try {
        const response = await fetch(key, { cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]) });
        if (!response.ok) throw new Error("Source unavailable");
        const data = await response.json() as T;
        if (!controller.signal.aborted) setResult({ key, data, error: null });
      } catch {
        if (!controller.signal.aborted) {
          setResult((previous) => ({ key, data: previous?.key === key ? previous.data : null, error: "Source unavailable" }));
        }
      } finally {
        pending = false;
      }
    }
    void load();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, refreshMs);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [key, refreshMs, timeoutMs]);

  if (!base) return { data: null, error: "The terminal market API is not configured.", loading: false };
  if (key === null) return { data: null, error: null, loading: false };
  if (result?.key !== key) return { data: null, error: null, loading: true };
  return { data: result.data, error: result.error, loading: false };
}
