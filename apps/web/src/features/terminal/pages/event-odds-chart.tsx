"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { WorkspaceOutcomeObservation, WorkspacePerpCandle } from "@naryx/sdk";
import { CandlestickSeries, ColorType, createChart, LineSeries, type ISeriesApi, type UTCTimestamp } from "lightweight-charts";
import { CHART_COLORS } from "../pro/chart-colors";
import styles from "./market-workspace.module.css";

export function EventOddsChart({ observations, candles = [], onReplay }: { observations: readonly WorkspaceOutcomeObservation[];
  candles?: readonly WorkspacePerpCandle[]; onReplay?: (atMs: number | null) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const series = useRef<ISeriesApi<"Line"> | null>(null);
  const priceSeries = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const nextSample = cursor === null ? -1 : observations.findIndex((item) => item.atMs > cursor);
  const index = nextSample < 0 ? observations.length - 1 : nextSample - 1;
  const sample = observations[index];
  const showOdds = observations.length > 0;
  const showPrice = candles.length > 0;
  const candleLimit = cursor ?? Infinity;
  const visibleCandles = useMemo(() => Array.from(new Map(candles.filter((bar) => bar.closesAtMs <= candleLimit).map((bar) => {
    const time = Math.floor(bar.startsAtMs / 1_000) as UTCTimestamp;
    return [time, { time, open: Number(bar.open), high: Number(bar.high), low: Number(bar.low), close: Number(bar.close) }] as const;
  })).values()), [candles, candleLimit]);
  const points = useMemo(() => Array.from(new Map(observations.slice(0, index + 1).map((item) => {
    const time = Math.floor(item.atMs / 1_000) as UTCTimestamp;
    return [time, { time, value: item.yesPriceMicros / 10_000 }] as const;
  })).values()), [observations, index]);

  useEffect(() => {
    if (host.current === null) return;
    const chart = createChart(host.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: CHART_COLORS.background }, textColor: CHART_COLORS.text },
      grid: { vertLines: { color: CHART_COLORS.grid }, horzLines: { color: CHART_COLORS.grid } },
      timeScale: { timeVisible: true, secondsVisible: false },
    });
    if (showPrice) priceSeries.current = chart.addSeries(CandlestickSeries, {
      upColor: CHART_COLORS.up, downColor: CHART_COLORS.down, wickUpColor: CHART_COLORS.up,
      wickDownColor: CHART_COLORS.down, borderVisible: false,
    });
    if (showOdds) series.current = chart.addSeries(LineSeries, { color: CHART_COLORS.brand, lineWidth: 2, priceLineVisible: false,
      priceFormat: { type: "custom", minMove: 0.1, formatter: (value: number) => `${value.toFixed(1)}%` },
    }, showPrice ? 1 : 0);
    return () => { series.current = null; priceSeries.current = null; chart.remove(); };
  }, [showOdds, showPrice]);

  useEffect(() => {
    series.current?.setData(points);
    priceSeries.current?.setData(visibleCandles);
  }, [points, visibleCandles, showOdds, showPrice]);

  return (
    <>
      <div ref={host} className={showOdds && showPrice ? styles.combinedChart : styles.oddsChart} aria-label={showOdds ? "Event odds and available reference market history" : "Market price history"} />
      {showOdds ? <div className={styles.replay}>
        <label><span>Replay observed odds</span><input type="range" min={0} max={Math.max(0, observations.length - 1)} value={Math.max(0, index)} onChange={(e) => {
          const selected = observations[Number(e.target.value)]?.atMs ?? null;
          setCursor(selected);
          onReplay?.(selected);
        }} /></label>
        {sample ? <output>{new Date(sample.atMs).toLocaleString()} <strong>{(sample.yesPriceMicros / 10_000).toFixed(1)}%</strong></output> : null}
        {cursor !== null ? <button type="button" onClick={() => { setCursor(null); onReplay?.(null); }}>Latest</button> : null}
      </div> : null}
    </>
  );
}
