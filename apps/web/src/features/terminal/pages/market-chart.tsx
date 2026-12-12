"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { WorkspacePerpCandle } from "@naryx/sdk";
import { AreaSeries, CandlestickSeries, ColorType, createChart, CrosshairMode, LineSeries, LineStyle, type IChartApi, type UTCTimestamp } from "lightweight-charts";
import { CHART_COLORS } from "../pro/chart-colors";
import styles from "./market-chart.module.css";

type Bar = { time: UTCTimestamp; open: number; high: number; low: number; close: number };
const FRAMES = [["1H", 1], ["4H", 4], ["1D", 24]] as const;
const STYLES = ["Candles", "Line", "Area"] as const;
const HOUR = 3_600;

function aggregate(candles: readonly WorkspacePerpCandle[], hours: number): Bar[] {
  const buckets = new Map<number, Bar>();
  for (const candle of [...candles].sort((a, b) => a.startsAtMs - b.startsAtMs)) {
    const open = Number(candle.open), high = Number(candle.high), low = Number(candle.low), close = Number(candle.close);
    if (![open, high, low, close].every(Number.isFinite)) continue;
    const start = Math.floor(candle.startsAtMs / 1_000 / (hours * HOUR)) * hours * HOUR;
    const bar = buckets.get(start);
    if (bar) { bar.high = Math.max(bar.high, high); bar.low = Math.min(bar.low, low); bar.close = close; }
    else buckets.set(start, { time: start as UTCTimestamp, open, high, low, close });
  }
  return [...buckets.values()];
}

function movingAverage(bars: readonly Bar[], length: number) {
  return bars.slice(length - 1).map((bar, index) => ({
    time: bar.time, value: bars.slice(index, index + length).reduce((sum, item) => sum + item.close, 0) / length,
  }));
}

const figure = (value: number) => value.toLocaleString(undefined, { maximumFractionDigits: value < 10 ? 5 : 2 });

export function MarketChart({ candles, source }: { candles: readonly WorkspacePerpCandle[]; source?: string }) {
  const host = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const [frame, setFrame] = useState<number>(1);
  const [kind, setKind] = useState<(typeof STYLES)[number]>("Candles");
  const [average, setAverage] = useState(true);
  const bars = useMemo(() => aggregate(candles, frame), [candles, frame]);
  const [hover, setHover] = useState<Bar | null>(null);
  const shown = hover ?? bars.at(-1) ?? null;
  const previous = shown ? bars[bars.findIndex((bar) => bar.time === shown.time) - 1] : undefined;
  const move = shown ? shown.close - (previous?.close ?? shown.open) : 0;
  const movePct = shown ? move / (previous?.close ?? shown.open) * 100 : 0;

  useEffect(() => {
    if (!host.current) return;
    const api = createChart(host.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: CHART_COLORS.background }, textColor: CHART_COLORS.text, fontSize: 11, attributionLogo: false },
      localization: { priceFormatter: figure },
      grid: { vertLines: { color: CHART_COLORS.grid }, horzLines: { color: CHART_COLORS.grid } },
      crosshair: { mode: CrosshairMode.Normal, vertLine: { color: CHART_COLORS.crosshair, labelBackgroundColor: CHART_COLORS.label, style: LineStyle.Dashed },
        horzLine: { color: CHART_COLORS.crosshair, labelBackgroundColor: CHART_COLORS.label, style: LineStyle.Dashed } },
      rightPriceScale: { borderColor: CHART_COLORS.border, scaleMargins: { top: 0.12, bottom: 0.08 } },
      timeScale: { borderColor: CHART_COLORS.border, timeVisible: true, secondsVisible: false, rightOffset: 6 },
    });
    chart.current = api;
    return () => { chart.current = null; api.remove(); };
  }, []);

  useEffect(() => {
    const api = chart.current;
    if (!api || !bars.length) return;
    const last = bars.at(-1)!;
    const tone = last.close >= last.open ? CHART_COLORS.up : CHART_COLORS.down;
    const main = kind === "Candles"
      ? api.addSeries(CandlestickSeries, { upColor: CHART_COLORS.up, downColor: CHART_COLORS.down, wickUpColor: CHART_COLORS.up, wickDownColor: CHART_COLORS.down, borderVisible: false })
      : kind === "Line"
        ? api.addSeries(LineSeries, { color: CHART_COLORS.priceLine, lineWidth: 2 })
        : api.addSeries(AreaSeries, { lineColor: CHART_COLORS.priceLine, topColor: "rgba(165, 165, 173, 0.18)", bottomColor: "rgba(165, 165, 173, 0)", lineWidth: 2 });
    main.applyOptions({ priceLineColor: tone, priceLineStyle: LineStyle.Dotted });
    if (kind === "Candles") main.setData(bars);
    else main.setData(bars.map((bar) => ({ time: bar.time, value: bar.close })));
    const ma = average && bars.length > 20 ? api.addSeries(LineSeries, { color: CHART_COLORS.ma20, lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false }) : null;
    ma?.setData(movingAverage(bars, 20));
    api.timeScale().fitContent();
    const onMove = (param: { time?: unknown; seriesData: Map<unknown, unknown> }) => {
      const time = param.time as UTCTimestamp | undefined;
      setHover(time === undefined ? null : bars.find((bar) => bar.time === time) ?? null);
    };
    api.subscribeCrosshairMove(onMove);
    return () => {
      if (chart.current !== api) return;
      api.unsubscribeCrosshairMove(onMove); api.removeSeries(main); if (ma) api.removeSeries(ma);
    };
  }, [bars, kind, average]);

  return <div className={styles.wrap}>
    <div className={styles.toolbar}>
      <div className={styles.group} role="group" aria-label="Timeframe">
        {FRAMES.map(([label, hours]) => <button key={label} type="button" aria-pressed={frame === hours} onClick={() => setFrame(hours)}>{label}</button>)}
      </div>
      <span className={styles.divider} />
      <div className={styles.group} role="group" aria-label="Chart style">
        {STYLES.map((label) => <button key={label} type="button" aria-pressed={kind === label} onClick={() => setKind(label)}>{label}</button>)}
      </div>
      <span className={styles.divider} />
      <button type="button" className={styles.toggle} aria-pressed={average} onClick={() => setAverage(!average)}>MA 20</button>
      {source ? <span className={styles.source}>{source}</span> : null}
    </div>
    <div className={styles.canvas}>
      {shown ? <div className={styles.legend} aria-live="off">
        <span>{new Date(shown.time * 1_000).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
        <span>O <b>{figure(shown.open)}</b></span><span>H <b>{figure(shown.high)}</b></span>
        <span>L <b>{figure(shown.low)}</b></span><span>C <b>{figure(shown.close)}</b></span>
        <b className={move >= 0 ? styles.up : styles.down}>{move >= 0 ? "+" : ""}{figure(move)} ({movePct >= 0 ? "+" : ""}{movePct.toFixed(2)}%)</b>
        {average && bars.length > 20 ? <span className={styles.ma}>MA 20</span> : null}
      </div> : null}
      <div ref={host} className={styles.host} aria-label="Market price history" />
    </div>
  </div>;
}
