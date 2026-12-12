"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { WorkspacePerpCandle } from "@naryx/sdk";
import { CHART_INTERVALS, type Candle, type ChartInterval } from "../market-feed";
import { PriceChart, REFERENCE_INTERVAL_SETTING, REFERENCE_INTERVALS } from "../pro/price-chart";
import { usePersistedSetting } from "../persisted-setting";
import { PHOENIX_PUBLIC_API } from "./phoenix-market-panel";
import { useMarketWorkspace } from "./use-market-workspace";
import styles from "../pro/pro.module.css";

type PhoenixBar = { time: number; isFinal: boolean; volume?: number; open: number; high: number; low: number; close: number };

function aggregate(candles: readonly WorkspacePerpCandle[], interval: ChartInterval, volumeByTime: ReadonlyMap<number, number>): Candle[] {
  const seconds = CHART_INTERVALS.find((entry) => entry.id === interval)?.seconds ?? 3_600;
  const buckets = new Map<number, Candle>();
  for (const candle of [...candles].sort((a, b) => a.startsAtMs - b.startsAtMs)) {
    const open = Number(candle.open), high = Number(candle.high), low = Number(candle.low), close = Number(candle.close);
    if (![open, high, low, close].every(Number.isFinite)) continue;
    const time = Math.floor(candle.startsAtMs / 1_000 / seconds) * seconds;
    const previous = buckets.get(time);
    const volume = volumeByTime.get(candle.startsAtMs) ?? NaN;
    buckets.set(time, previous
      ? { ...previous, high: Math.max(previous.high, high), low: Math.min(previous.low, low), close, volume: previous.volume + volume }
      : { time, open, high, low, close, volume });
  }
  return [...buckets.values()];
}

export function MarketChart({ candles, source = "Phoenix", title, symbol }: {
  candles: readonly WorkspacePerpCandle[];
  source?: string;
  title: string;
  symbol: string;
}) {
  const panel = useRef<HTMLElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    const update = () => setFullscreen(document.fullscreenElement === panel.current);
    document.addEventListener("fullscreenchange", update);
    return () => document.removeEventListener("fullscreenchange", update);
  }, []);
  const [interval] = usePersistedSetting<ChartInterval>(REFERENCE_INTERVAL_SETTING.key, REFERENCE_INTERVAL_SETTING.fallback,
    REFERENCE_INTERVALS.map((entry) => entry.id));
  const intraday = interval === "5m" || interval === "15m";
  const end = candles.at(-1)?.closesAtMs;
  const first = intraday && end !== undefined ? end - (interval === "5m" ? 12 : 48) * 3_600_000 : candles[0]?.startsAtMs;
  const path = first !== undefined && end !== undefined ? `/v1/candles_v2/${encodeURIComponent(symbol)}?${new URLSearchParams({
    timeframe: intraday ? interval : "1h", from: String(first), to: String(end), includePartial: "false", limit: "200",
  })}` : null;
  const bars = useMarketWorkspace<{ bars?: PhoenixBar[] }>(PHOENIX_PUBLIC_API, path, 120_000);
  const observed = useMemo(() => {
    const rows = new Map<number, Candle>();
    if (!Array.isArray(bars.data?.bars)) return rows;
    for (const bar of bars.data.bars) {
      if (bar?.isFinal !== true || !Number.isSafeInteger(bar.time) || bar.time <= 0
        || ![bar.open, bar.high, bar.low, bar.close].every((value) => Number.isFinite(value) && value > 0)
        || bar.low > Math.min(bar.open, bar.close) || bar.high < Math.max(bar.open, bar.close)) continue;
      const volume = typeof bar.volume === "number" && Number.isFinite(bar.volume) && bar.volume >= 0 ? bar.volume : NaN;
      rows.set(bar.time, { time: bar.time / 1_000, open: bar.open, high: bar.high, low: bar.low, close: bar.close, volume });
    }
    return rows;
  }, [bars.data]);
  const feed = useMemo(() => {
    const volumeByTime = new Map([...observed].map(([time, bar]) => [time, bar.volume]));
    const intradayBars = [...observed.values()].sort((a, b) => a.time - b.time);
    return {
      label: "REFERENCE" as const,
      sourceNote: source,
      candles: (_series: unknown, frame: ChartInterval) => frame === "5m" || frame === "15m"
        ? (interval === frame ? intradayBars : []) : aggregate(candles, frame, intraday ? new Map() : volumeByTime),
      seriesMeta: () => ({
        title,
        unit: "USD",
        precision: Number(candles.at(-1)?.close) < 10 ? 5 : 2,
        volume: intraday ? intradayBars.some((bar) => Number.isFinite(bar.volume))
          : candles.some((candle) => Number.isFinite(volumeByTime.get(candle.startsAtMs))),
        empty: intraday ? { title: bars.loading ? "Loading Phoenix candles" : "No finalized candles", detail: bars.error ?? "" } : undefined,
      }),
    };
  }, [candles, source, title, interval, intraday, observed, bars.loading, bars.error]);

  return <section className={styles.chartPanel} ref={panel} aria-label={title}>
    <div className={styles.referenceChartHead}>
      <span>Price chart</span>
      <button type="button" className={styles.iconButton} aria-label="Toggle full screen" aria-pressed={fullscreen}
        title={fullscreen ? "Exit full screen" : "Full screen"} onClick={() => {
          if (document.fullscreenElement === panel.current) void document.exitFullscreen().catch(() => undefined);
          else void panel.current?.requestFullscreen?.().catch(() => undefined);
        }}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 6V2.5H6M13.5 10v3.5H10M10 2.5h3.5V6M6 13.5H2.5V10" /></svg>
      </button>
    </div>
    <PriceChart feed={feed} reference={intraday ? "Phoenix candles" : source} />
  </section>;
}
