"use client";

import { useEffect, useMemo, useRef } from "react";
import type { WorkspaceOutcomeObservation, WorkspacePerpCandle } from "@naryx/sdk";
import { CandlestickSeries, ColorType, createChart, LineSeries, type IChartApi, type ISeriesApi, type UTCTimestamp } from "lightweight-charts";
import { CHART_COLORS } from "../pro/chart-colors";
import styles from "./market-workspace.module.css";
import events from "./events-view.module.css";

const priceFormat = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function EventOddsChart({ observations, candles = [], cursor = null, onReplay }: { observations: readonly WorkspaceOutcomeObservation[];
  candles?: readonly WorkspacePerpCandle[]; cursor?: number | null; onReplay?: (atMs: number | null) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const fitted = useRef(false);
  const series = useRef<ISeriesApi<"Line"> | null>(null);
  const priceSeries = useRef<ISeriesApi<"Candlestick"> | null>(null);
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
    const api = createChart(host.current, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: CHART_COLORS.background },
        textColor: CHART_COLORS.text,
        panes: { separatorColor: CHART_COLORS.border, separatorHoverColor: CHART_COLORS.label },
      },
      grid: { vertLines: { color: CHART_COLORS.grid }, horzLines: { color: CHART_COLORS.grid } },
      timeScale: { timeVisible: true, secondsVisible: false },
    });
    chart.current = api;
    fitted.current = false;
    if (showOdds) series.current = api.addSeries(LineSeries, {
      color: CHART_COLORS.priceLine, lineWidth: 2, priceLineVisible: false,
      priceFormat: { type: "custom", minMove: 0.1, formatter: (value: number) => `${value.toFixed(1)}%` },
    });
    if (showPrice) priceSeries.current = api.addSeries(CandlestickSeries, {
      upColor: CHART_COLORS.up, downColor: CHART_COLORS.down, wickUpColor: CHART_COLORS.up,
      wickDownColor: CHART_COLORS.down, borderVisible: false,
      priceFormat: { type: "custom", minMove: 0.01, formatter: priceFormat.format },
    }, showOdds ? 1 : 0);
    if (showOdds && showPrice) {
      const [oddsPane, pricePane] = api.panes();
      oddsPane.setStretchFactor(2);
      pricePane.setStretchFactor(1);
    }
    return () => {
      chart.current = null;
      series.current = null;
      priceSeries.current = null;
      api.remove();
    };
  }, [showOdds, showPrice]);

  useEffect(() => {
    series.current?.setData(points);
    priceSeries.current?.setData(visibleCandles);
    if (!fitted.current && chart.current && (points.length || visibleCandles.length)) {
      const timeScale = chart.current.timeScale();
      if (points.length > 1) {
        timeScale.setVisibleRange({ from: points[0].time, to: points[points.length - 1].time });
      } else {
        timeScale.fitContent();
      }
      fitted.current = true;
    }
  }, [points, visibleCandles, showOdds, showPrice]);

  return (
    <>
      <div ref={host} className={events.chart} aria-label={showOdds ? "Event odds and available reference market history" : "Market price history"} />
      {showOdds && onReplay ? <div className={styles.replay}>
        <label><span>Replay observed odds</span><input type="range" min={0} max={Math.max(0, observations.length - 1)} value={Math.max(0, index)} onChange={(e) => {
          const selected = observations[Number(e.target.value)]?.atMs ?? null;
          onReplay(selected);
        }} /></label>
        {sample ? <output>{new Date(sample.atMs).toLocaleString()} <strong>{(sample.yesPriceMicros / 10_000).toFixed(1)}%</strong></output> : null}
        {cursor !== null ? <button type="button" onClick={() => onReplay(null)}>Latest</button> : null}
      </div> : null}
    </>
  );
}
