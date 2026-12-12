"use client";

import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import type {
  CandlestickData,
  CrosshairMode,
  HistogramData,
  IChartApi,
  IPriceLine,
  ISeriesApi,
  LineData,
  MouseEventParams,
  SeriesType,
  PriceScaleMode,
  Time,
  UTCTimestamp,
  WhitespaceData,
} from "lightweight-charts";
import {
  CHART_INTERVAL_SETTING,
  CHART_INTERVALS,
  chartSeriesSetting,
  type Candle,
  type ChartInterval,
  type ChartSeriesKey,
  type MarketFeed,
} from "../market-feed";
import { usePersistedFlag, usePersistedSetting } from "../persisted-setting";
import { useTerminal } from "../shell/terminal-context";
import { CHART_COLORS } from "./chart-colors";
import { ChartTools, type ChartCursorMode, type DrawingTool } from "./chart-tools";
import styles from "./pro.module.css";

export const REFERENCE_INTERVALS = CHART_INTERVALS.filter(({ seconds }) => seconds >= 300);
export const REFERENCE_INTERVAL_SETTING = { key: "chart.referenceInterval", fallback: "1h" } as const;
const RANGES = [["1D", 86_400], ["3D", 259_200], ["7D", 604_800]] as const;
type DrawingPoint = { time: UTCTimestamp; value: number };
type Drawing = { scope: string; tool: DrawingTool; points: readonly [DrawingPoint, DrawingPoint] };
type ScaleMode = "Price" | "Log" | "%";
type ChartFeed = Pick<MarketFeed, "label" | "sourceNote" | "candles" | "seriesMeta">;

type ChartStyle = "candles" | "bars" | "line" | "area";

const CHART_STYLES: readonly { id: ChartStyle; label: string; icon: ReactNode }[] = [
  {
    id: "candles",
    label: "Candles",
    icon: (
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="M4.5 1.5v3M4.5 11v3.5M11.5 1.5V5M11.5 12.5v2" />
        <rect x="2.75" y="4.5" width="3.5" height="6.5" rx="0.5" />
        <rect x="9.75" y="5" width="3.5" height="7.5" rx="0.5" className={styles.iconFill} />
      </svg>
    ),
  },
  {
    id: "bars",
    label: "Bars",
    icon: (
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="M4.5 2v12M2.5 5h2M4.5 11h2M11.5 3v11M9.5 6h2M11.5 12h2" />
      </svg>
    ),
  },
  {
    id: "line",
    label: "Line",
    icon: (
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="M1.5 12.5 5.5 7l3 3 6-7.5" />
      </svg>
    ),
  },
  {
    id: "area",
    label: "Area",
    icon: (
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="M1.5 12 5.5 6.5l3 3 6-7v12h-13Z" className={styles.iconFill} />
        <path d="M1.5 12 5.5 6.5l3 3 6-7" />
      </svg>
    ),
  },
];

const SERIES: readonly { id: ChartSeriesKey; label: string }[] = [
  { id: "spot", label: "Spot" },
  { id: "perp", label: "Perp" },
  { id: "basis", label: "Basis" },
];

function movingAverage(slots: readonly (Candle | WhitespaceData<Time>)[], length: number): (LineData<Time> | WhitespaceData<Time>)[] {
  const points: (LineData<Time> | WhitespaceData<Time>)[] = [];
  const closes: number[] = [];
  let sum = 0;
  for (const slot of slots) {
    if (!("close" in slot)) {
      closes.length = 0;
      sum = 0;
      points.push({ time: slot.time });
      continue;
    }
    closes.push(slot.close);
    sum += slot.close;
    if (closes.length > length) sum -= closes.shift() ?? 0;
    points.push(closes.length === length
      ? { time: slot.time as UTCTimestamp, value: sum / length }
      : { time: slot.time as UTCTimestamp });
  }
  return points;
}

function formatValue(value: number, precision: number): string {
  return value.toLocaleString("en-US", { minimumFractionDigits: precision, maximumFractionDigits: precision });
}

function formatVolume(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(2)}K`;
  return value.toFixed(0);
}

interface ChartSeries {
  readonly chart: IChartApi;
  readonly price: ISeriesApi<SeriesType>;
  readonly drawing: ISeriesApi<"Line">;
  /** Candles and bars take OHLC points; line and area take close values. */
  readonly ohlc: boolean;
  readonly volume: ISeriesApi<"Histogram"> | undefined;
  readonly averages: readonly { readonly series: ISeriesApi<"Line">; readonly length: number }[];
  readonly scaleModes: Readonly<Record<ScaleMode, PriceScaleMode>>;
  readonly cursorModes: Readonly<Record<ChartCursorMode, CrosshairMode>>;
  byTime: Map<number, Candle>;
}

/** Whitespace slots filled into gaps, beyond which each further gap gets a single slot. */
const MAX_GAP_SLOTS = 2_000;

/**
 * The candles with an empty slot for every missing bucket between them, so a gap in the data
 * reads as a gap on the time axis instead of adjacent bars, and a line or area breaks across it.
 */
function withGaps(candles: readonly Candle[], seconds: number): (Candle | WhitespaceData<Time>)[] {
  const slots: (Candle | WhitespaceData<Time>)[] = [];
  let budget = MAX_GAP_SLOTS;
  let previous: number | undefined;
  for (const candle of candles) {
    if (previous !== undefined && candle.time - previous > seconds) {
      slots.push({ time: (previous + seconds) as UTCTimestamp });
      for (let time = previous + 2 * seconds; time < candle.time && budget > 0; time += seconds, budget -= 1) {
        slots.push({ time: time as UTCTimestamp });
      }
    }
    slots.push(candle);
    previous = candle.time;
  }
  return slots;
}

function applyCandles(target: ChartSeries, candles: readonly Candle[], seconds: number): void {
  const slots = withGaps(candles, seconds);
  const time = (slot: Candle | WhitespaceData<Time>) => slot.time as UTCTimestamp;
  const isCandle = (slot: Candle | WhitespaceData<Time>): slot is Candle => "close" in slot;
  if (target.ohlc) {
    target.price.setData(slots.map((slot): CandlestickData<Time> | WhitespaceData<Time> => isCandle(slot)
      ? { time: time(slot), open: slot.open, high: slot.high, low: slot.low, close: slot.close }
      : { time: time(slot) }));
  } else {
    target.price.setData(slots.map((slot) => isCandle(slot) ? { time: time(slot), value: slot.close } : { time: time(slot) }));
  }
  target.volume?.setData(
    slots.map((slot): HistogramData<Time> | WhitespaceData<Time> => isCandle(slot) && Number.isFinite(slot.volume)
      ? { time: time(slot), value: slot.volume, color: slot.close >= slot.open ? CHART_COLORS.upVolume : CHART_COLORS.downVolume }
      : { time: time(slot) }),
  );
  for (const average of target.averages) average.series.setData(movingAverage(slots, average.length));
  target.byTime = new Map(candles.map((candle) => [candle.time, candle]));
}

function fitInitialView(chart: IChartApi, candleCount: number, reference: boolean) {
  const scale = chart.timeScale();
  if (reference || candleCount <= 32) {
    scale.fitContent();
    scale.applyOptions({ barSpacing: Math.min(scale.options().barSpacing, 18) });
  } else {
    scale.scrollToRealTime();
  }
}

interface Legend {
  candle: Candle;
  change: number;
  changePercent: number;
}

export function PriceChart({ feed, reference }: { feed: ChartFeed; reference?: string }) {
  const { selectedDomain } = useTerminal();
  const seriesSetting = chartSeriesSetting(selectedDomain);
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ChartSeries | null>(null);
  const markerRef = useRef<IPriceLine | null>(null);
  const cursorRef = useRef<ChartCursorMode>("crosshair");
  const intervals = reference ? REFERENCE_INTERVALS : CHART_INTERVALS;
  const [interval, setChartInterval] = usePersistedSetting<ChartInterval>(reference ? REFERENCE_INTERVAL_SETTING.key : CHART_INTERVAL_SETTING.key,
    reference ? REFERENCE_INTERVAL_SETTING.fallback : CHART_INTERVAL_SETTING.fallback, intervals.map((entry) => entry.id));
  const [style, setStyle] = usePersistedSetting<ChartStyle>("chart.style", "candles", CHART_STYLES.map((entry) => entry.id));
  const [packageSeries, setSeriesKey] = usePersistedSetting<ChartSeriesKey>(seriesSetting.key, seriesSetting.fallback, SERIES.map((entry) => entry.id));
  const seriesKey = reference ? "perp" : packageSeries;
  const [showVolume, setShowVolume] = usePersistedFlag("chart.volume", true);
  const [showMa20, setShowMa20] = usePersistedFlag("chart.ma20", true);
  const [showMa50, setShowMa50] = usePersistedFlag("chart.ma50", false);
  const [legend, setLegend] = useState<Legend | null>(null);
  const [ready, setReady] = useState(false);
  const [cursor, setCursor] = useState<ChartCursorMode>("crosshair");
  const [markerPrice, setMarkerPrice] = useState<number | null>(null);

  const [scaleMode, setScaleMode] = useState<ScaleMode>("Price");
  const scaleModeRef = useRef<ScaleMode>("Price");
  const firstPoint = useRef<DrawingPoint | null>(null);
  const [drawingTool, setDrawingTool] = useState<DrawingTool | null>(null);
  const [drawing, setDrawing] = useState<Drawing | null>(null);
  const drawingRef = useRef<Drawing | null>(null);
  const [placingSecond, setPlacingSecond] = useState(false);
  const candles = useMemo(() => feed.candles(seriesKey, interval), [feed, seriesKey, interval]);
  const candlesRef = useRef<readonly Candle[]>(candles);
  const meta = feed.seriesMeta(seriesKey);
  const hasVolume = meta.volume !== false;
  const scope = `${meta.title}:${seriesKey}`;
  const visibleDrawing = drawing?.scope === scope ? drawing : null;
  const relativeScales = meta.unit !== "bps" && candles.length > 1 && candles.every((candle) => candle.low > 0);
  const canUseRelative = useRef(relativeScales);
  useEffect(() => {
    canUseRelative.current = relativeScales;
    const target = seriesRef.current;
    if (target && !relativeScales) target.chart.priceScale("right").applyOptions({ mode: target.scaleModes.Price });
  }, [relativeScales]);
  const seconds = CHART_INTERVALS.find((entry) => entry.id === interval)?.seconds ?? 60;
  const lastLegend = useMemo<Legend | null>(() => {
    const last = candles[candles.length - 1];
    if (last === undefined) return null;
    const change = last.close - last.open;
    return { candle: last, change, changePercent: last.open === 0 ? 0 : (change / Math.abs(last.open)) * 100 };
  }, [candles]);

  // The latest candles for a chart that is still loading; data updates never rebuild the chart.
  useEffect(() => {
    candlesRef.current = candles;
  }, [candles]);

  useEffect(() => {
    let disposed = false;
    let chart: IChartApi | null = null;
    const container = containerRef.current;
    if (container === null) return;
    void import("lightweight-charts").then((library) => {
      if (disposed) return;
      const { createChart, CandlestickSeries, BarSeries, LineSeries, AreaSeries, HistogramSeries, CrosshairMode, LineStyle, PriceScaleMode } = library;
      const monoFamily = getComputedStyle(container).getPropertyValue("--font-geist-mono").trim();
      chart = createChart(container, {
        autoSize: true,
        layout: {
          background: { color: CHART_COLORS.background },
          textColor: CHART_COLORS.text,
          fontFamily: `${monoFamily === "" ? "" : `${monoFamily}, `}ui-monospace, SFMono-Regular, Menlo, monospace`,
          fontSize: 11,
          attributionLogo: true,
        },
        grid: { vertLines: { color: CHART_COLORS.grid }, horzLines: { color: CHART_COLORS.grid } },
        rightPriceScale: { borderColor: CHART_COLORS.border, scaleMargins: { top: 0.16, bottom: showVolume && hasVolume ? 0.22 : 0.08 } },
        timeScale: { borderColor: CHART_COLORS.border, timeVisible: interval !== "1d", secondsVisible: false, rightOffset: 6, barSpacing: 6 },
        crosshair: {
          mode: cursorRef.current === "pointer" ? CrosshairMode.Hidden : CrosshairMode.Normal,
          vertLine: { color: CHART_COLORS.crosshair, width: 1, style: LineStyle.Dashed, labelBackgroundColor: CHART_COLORS.label },
          horzLine: { color: CHART_COLORS.crosshair, width: 1, style: LineStyle.Dashed, labelBackgroundColor: CHART_COLORS.label },
        },
        localization: { locale: "en-US", priceFormatter: (value: number) => formatValue(value, meta.precision) },
      });
      chartRef.current = chart;
      const priceFormat = { type: "price" as const, precision: meta.precision, minMove: 1 / 10 ** meta.precision };
      let price: ISeriesApi<SeriesType>;
      if (style === "candles") {
        price = chart.addSeries(CandlestickSeries, {
          upColor: CHART_COLORS.up,
          downColor: CHART_COLORS.down,
          borderVisible: false,
          wickUpColor: CHART_COLORS.up,
          wickDownColor: CHART_COLORS.down,
          priceFormat,
        });
      } else if (style === "bars") {
        price = chart.addSeries(BarSeries, { upColor: CHART_COLORS.up, downColor: CHART_COLORS.down, thinBars: false, priceFormat });
      } else if (style === "line") {
        price = chart.addSeries(LineSeries, { color: CHART_COLORS.brand, lineWidth: 2, priceFormat });
      } else {
        price = chart.addSeries(AreaSeries, {
          lineColor: CHART_COLORS.brand,
          topColor: CHART_COLORS.brandFillTop,
          bottomColor: CHART_COLORS.brandFillBottom,
          lineWidth: 2,
          priceFormat,
        });
      }
      let volume: ISeriesApi<"Histogram"> | undefined;
      if (showVolume && hasVolume) {
        volume = chart.addSeries(HistogramSeries, { priceScaleId: "volume", priceFormat: { type: "volume" }, lastValueVisible: false, priceLineVisible: false });
        volume.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
      }
      const averages: { series: ISeriesApi<"Line">; length: number }[] = [];
      for (const [enabled, length, color] of [[showMa20, 20, CHART_COLORS.ma20], [showMa50, 50, CHART_COLORS.ma50]] as const) {
        if (!enabled) continue;
        averages.push({ series: chart.addSeries(LineSeries, { color, lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false }), length });
      }
      const drawingSeries = chart.addSeries(LineSeries, {
        color: CHART_COLORS.brand, lineWidth: 2, priceLineVisible: false, lastValueVisible: false,
        crosshairMarkerVisible: false, autoscaleInfoProvider: () => null,
        priceFormat,
      });
      drawingSeries.setData(drawingRef.current?.scope === scope
        ? [...drawingRef.current.points].sort((a, b) => a.time - b.time) : []);
      chart.subscribeClick((param: MouseEventParams<Time>) => {
        if (markerRef.current === null || param.point === undefined) return;
        const value = price.coordinateToPrice(param.point.y);
        if (value === null || !Number.isFinite(value)) return;
        const rounded = Number(value.toFixed(meta.precision));
        markerRef.current.applyOptions({ price: rounded });
        setMarkerPrice(rounded);
      });
      chart.subscribeCrosshairMove((param: MouseEventParams<Time>) => {
        const candle = typeof param.time === "number" ? seriesRef.current?.byTime.get(param.time) : undefined;
        if (candle === undefined) return setLegend(null);
        const change = candle.close - candle.open;
        setLegend({ candle, change, changePercent: candle.open === 0 ? 0 : (change / Math.abs(candle.open)) * 100 });
      });
      price.applyOptions({ priceLineColor: CHART_COLORS.priceLine, priceLineStyle: LineStyle.Dotted });
      const scaleModes = { Price: PriceScaleMode.Normal, Log: PriceScaleMode.Logarithmic, "%": PriceScaleMode.Percentage };
      chart.priceScale("right").applyOptions({ mode: scaleModes[canUseRelative.current ? scaleModeRef.current : "Price"] });
      seriesRef.current = { chart, price, drawing: drawingSeries, ohlc: style === "candles" || style === "bars", volume, averages, scaleModes, cursorModes: { pointer: CrosshairMode.Hidden, crosshair: CrosshairMode.Normal }, byTime: new Map() };
      applyCandles(seriesRef.current, candlesRef.current, seconds);
      fitInitialView(chart, candlesRef.current.length, Boolean(reference));
      setLegend(null);
      chooseDrawing(null);
      setMarkerPrice(null);
      setReady(true);
    });
    return () => {
      disposed = true;
      chart?.remove();
      chartRef.current = null;
      seriesRef.current = null;
      markerRef.current = null;
    };
  }, [style, showVolume, hasVolume, showMa20, showMa50, interval, seconds, meta.precision, meta.title, seriesKey, reference, scope]);

  // New candles update the series in place, so zoom, scroll, and the crosshair survive live data.
  useEffect(() => {
    const target = seriesRef.current;
    if (target === null) return;
    const empty = target.byTime.size === 0;
    applyCandles(target, candles, seconds);
    if (empty && candles.length) fitInitialView(target.chart, candles.length, Boolean(reference));
  }, [candles, seconds, reference]);

  const shown = legend ?? lastLegend;
  const tone = shown === null || shown.change === 0 ? undefined : shown.change > 0 ? styles.up : styles.down;
  const intervalLabel = CHART_INTERVALS.find((entry) => entry.id === interval)?.label ?? interval;
  const sourceLabel = meta.label ?? feed.label;
  const sourceText = reference ?? (sourceLabel === "REFERENCE" ? seriesKey === "basis" ? "Spot/perp index" : `${seriesKey === "spot" ? "Spot" : "Perp"} index`
    : sourceLabel === "FIXTURE" ? "Sample data"
      : sourceLabel === "OBSERVED" ? seriesKey === "basis" ? "Package trades" : "Observed prices"
        : "Data unavailable");
  const chartTitle = seriesKey === "basis" ? meta.unit === "bps" ? "Perp minus spot basis" : "Package price" : meta.title;
  const flatBasis = !reference && seriesKey === "basis" && meta.unit === "bps" && candles.length > 1
    && candles.every((candle) => candle.high === candles[0].close && candle.low === candles[0].close);

  function chooseDrawing(tool: DrawingTool | null) {
    firstPoint.current = null;
    setDrawingTool(tool);
    setPlacingSecond(false);
  }

  function placeDrawing(event: ReactMouseEvent<HTMLDivElement>) {
    const target = seriesRef.current;
    if (!target || !drawingTool) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - bounds.left, y = event.clientY - bounds.top;
    const pane = target.chart.paneSize();
    if (x < 0 || x >= pane.width || y < 0 || y >= pane.height) return;
    const time = target.chart.timeScale().coordinateToTime(x);
    const value = target.price.coordinateToPrice(y);
    if (typeof time !== "number" || value === null || !Number.isFinite(value)) return;
    const point = { time: time as UTCTimestamp, value: Number(value.toFixed(meta.precision)) };
    const first = firstPoint.current;
    if (!first || first.time === time) {
      firstPoint.current = point;
      setPlacingSecond(true);
      return;
    }
    const next = { scope, tool: drawingTool, points: [first, point] } satisfies Drawing;
    drawingRef.current = next;
    target.drawing.setData([first, point].sort((a, b) => a.time - b.time));
    setDrawing(next);
    chooseDrawing(null);
  }

  function clearDrawing() {
    chooseDrawing(null);
    drawingRef.current = null;
    setDrawing(null);
    seriesRef.current?.drawing.setData([]);
  }

  function changeCursor(mode: ChartCursorMode) {
    chooseDrawing(null);
    cursorRef.current = mode;
    setCursor(mode);
    const target = seriesRef.current;
    if (target !== null) target.chart.applyOptions({ crosshair: { mode: target.cursorModes[mode] } });
  }

  function changeMarker(value: number | null) {
    chooseDrawing(null);
    const price = seriesRef.current?.price;
    if (price === undefined) return;
    if (value === null) {
      if (markerRef.current !== null) price.removePriceLine(markerRef.current);
      markerRef.current = null;
    } else if (Number.isFinite(value)) {
      if (markerRef.current === null) markerRef.current = price.createPriceLine({ price: value, color: CHART_COLORS.brand, lineWidth: 1, axisLabelVisible: true, title: "Marker" });
      else markerRef.current.applyOptions({ price: value });
    } else return;
    setMarkerPrice(value);
  }

  function changeScale(mode: ScaleMode) {
    const target = seriesRef.current;
    if (!target) return;
    scaleModeRef.current = mode;
    setScaleMode(mode);
    target.chart.priceScale("right").applyOptions({ mode: target.scaleModes[mode], autoScale: true });
  }

  function showRange(seconds: number) {
    const scale = chartRef.current?.timeScale();
    const first = candles[0], last = candles.at(-1);
    if (!scale || !first || !last) return;
    const from = Math.max(first.time, last.time - seconds);
    if (from < last.time) scale.setVisibleRange({ from: from as UTCTimestamp, to: last.time as UTCTimestamp });
  }

  function zoom(factor: number) {
    const scale = chartRef.current?.timeScale();
    if (scale === undefined) return;
    scale.applyOptions({ barSpacing: Math.max(0.5, Math.min(80, scale.options().barSpacing * factor)) });
  }

  function fitChart() {
    chartRef.current?.priceScale("right").applyOptions({ autoScale: true });
    chartRef.current?.timeScale().fitContent();
  }

  return (
    <>
      <div className={styles.chartToolbar} role="toolbar" aria-label="Chart controls">
        <div className={styles.intervals} role="group" aria-label="Interval">
          {intervals.map((entry) => (
            <button key={entry.id} type="button" aria-pressed={interval === entry.id} className={interval === entry.id ? styles.intervalActive : undefined} onClick={() => setChartInterval(entry.id)}>
              {entry.label}
            </button>
          ))}
        </div>
        <span className={styles.toolbarDivider} aria-hidden="true" />
        <div className={styles.iconGroup} role="group" aria-label="Chart type">
          {CHART_STYLES.map((entry) => (
            <button key={entry.id} type="button" aria-pressed={style === entry.id} aria-label={entry.label} title={entry.label} className={style === entry.id ? styles.iconActive : undefined} onClick={() => setStyle(entry.id)}>
              {entry.icon}
            </button>
          ))}
        </div>
        <span className={styles.toolbarDivider} aria-hidden="true" />
        {!reference ? <div className={styles.intervals} role="group" aria-label="Series">
          {SERIES.map((entry) => (
            <button key={entry.id} type="button" aria-pressed={seriesKey === entry.id} className={seriesKey === entry.id ? styles.intervalActive : undefined} onClick={() => setSeriesKey(entry.id)}>
              {entry.id === "basis" && feed.seriesMeta("basis").unit !== "bps" ? "Package" : entry.label}
            </button>
          ))}
        </div> : null}
        {!reference ? <span className={styles.toolbarDivider} aria-hidden="true" /> : null}
        <details className={styles.menu}>
          <summary>
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 12.5 6 8l3 2.5 5-6" /><path d="M11 4.5h3v3" /></svg>
            Indicators
          </summary>
          <div className={styles.menuPanel} role="group" aria-label="Indicators">
            {hasVolume ? <label><input type="checkbox" checked={showVolume} onChange={(event) => setShowVolume(event.target.checked)} /> Volume</label> : null}
            <label><input type="checkbox" checked={showMa20} onChange={(event) => setShowMa20(event.target.checked)} /> <i className={styles.swatchMa20} aria-hidden="true" /> MA 20</label>
            <label><input type="checkbox" checked={showMa50} onChange={(event) => setShowMa50(event.target.checked)} /> <i className={styles.swatchMa50} aria-hidden="true" /> MA 50</label>
          </div>
        </details>
      </div>
      <div className={styles.chartSourceRow}>
        <span>{chartTitle} <span className={styles.chartUnit}>{meta.unit} · {intervalLabel}</span></span>
        <span className={styles.chartSource} title={meta.note ?? feed.sourceNote} tabIndex={0}>{sourceText}</span>
      </div>
      {flatBasis ? (
        <div className={styles.chartNotice} role="status">
          <span>No basis movement in this window. This measures the spread, not the asset price.</span>
          <button type="button" onClick={() => setSeriesKey("spot")}>View spot price</button>
        </div>
      ) : null}
      <div className={styles.chartFrame}>
        <ChartTools
          ready={ready}
          hasData={candles.length > 0}
          cursor={cursor}
          markerActive={markerPrice !== null}
          drawingTool={drawingTool}
          hasDrawing={visibleDrawing !== null || drawingTool !== null}
          onDrawingTool={(tool) => {
            if (markerPrice !== null) changeMarker(null);
            chooseDrawing(drawingTool === tool ? null : tool);
          }}
          onClearDrawing={clearDrawing}
          onCursorChange={changeCursor}
          onMarkerToggle={() => changeMarker(markerPrice === null ? shown?.candle.close ?? null : null)}
          onZoom={zoom}
          onFit={fitChart}
          onLatest={() => chartRef.current?.timeScale().scrollToRealTime()}
        />
        <div className={styles.chartBody} data-cursor={drawingTool ? "crosshair" : cursor}>
          {drawingTool || visibleDrawing?.tool === "measure" ? <div className={styles.drawingStatus} role="status">
            {drawingTool ? placingSecond ? "Choose the second price" : "Choose the first price"
              : visibleDrawing ? <>{formatValue(visibleDrawing.points[1].value - visibleDrawing.points[0].value, meta.precision)} {meta.unit}
                {" · "}{visibleDrawing.points[0].value === 0 ? "-" : `${((visibleDrawing.points[1].value - visibleDrawing.points[0].value) / Math.abs(visibleDrawing.points[0].value) * 100).toFixed(2)}%`}</> : null}
          </div> : null}
          <div className={styles.chartLegend} aria-live="off">
            {shown === null ? null : (
              <span className={styles.legendValues}>
                <span>O<b className={tone}>{formatValue(shown.candle.open, meta.precision)}</b></span>
                <span>H<b className={tone}>{formatValue(shown.candle.high, meta.precision)}</b></span>
                <span>L<b className={tone}>{formatValue(shown.candle.low, meta.precision)}</b></span>
                <span>C<b className={tone}>{formatValue(shown.candle.close, meta.precision)}</b></span>
                <b className={tone}>
                  {shown.change >= 0 ? "+" : ""}{formatValue(shown.change, meta.precision)} ({shown.changePercent >= 0 ? "+" : ""}{shown.changePercent.toFixed(2)}%)
                </b>
              </span>
            )}
            {showVolume && hasVolume && shown !== null && Number.isFinite(shown.candle.volume) ? <span className={styles.legendValues}><span>Vol<b>{formatVolume(shown.candle.volume)}</b></span></span> : null}
            {showMa20 || showMa50 ? (
              <span className={styles.legendValues}>
                {showMa20 ? <span className={styles.legendMa20}>MA 20</span> : null}
                {showMa50 ? <span className={styles.legendMa50}>MA 50</span> : null}
              </span>
            ) : null}
          </div>
          {markerPrice === null ? null : (
            <div className={styles.markerEditor}>
              <label>Marker <input aria-label={`Price marker in ${meta.unit}`} type="number" step={1 / 10 ** meta.precision} value={markerPrice} onChange={(event) => { if (event.target.value !== "") changeMarker(event.target.valueAsNumber); }} /></label>
              <span>{meta.unit}</span>
              <button type="button" aria-label="Remove price marker" title="Remove price marker" onClick={() => changeMarker(null)}>×</button>
            </div>
          )}
          <div ref={containerRef} className={styles.chartCanvas} />
          {drawingTool ? <div className={styles.drawingOverlay} aria-hidden="true" onClick={placeDrawing} /> : null}
          {ready && candles.length === 0 ? (
            <div className={styles.chartEmpty} role="status">
              <strong>{meta.empty?.title ?? "No candles in this window"}</strong>
              {meta.empty === undefined ? null : <span>{meta.empty.detail}</span>}
            </div>
          ) : null}
          {ready ? null : (
            <div className={styles.chartSkeleton} role="status" aria-label="Loading chart">
              {Array.from({ length: 28 }, (_, index) => (
                <i key={index} style={{ height: `${28 + ((index * 37) % 46)}%` }} />
              ))}
            </div>
          )}
        </div>
      </div>
      <div className={styles.chartFooter}>
        <div className={styles.intervals} role="group" aria-label="Visible range">
          {RANGES.map(([label, range]) => <button key={label} type="button" disabled={candles.length < 2 || lastLegend === null || lastLegend.candle.time - candles[0]!.time + seconds < range}
            onClick={() => showRange(range)}>{label}</button>)}
          <button type="button" disabled={!candles.length} onClick={fitChart}>All</button>
        </div>
        <div className={styles.intervals} role="group" aria-label="Price scale">
          {(["Price", "Log", "%"] as const).map((mode) => <button key={mode} type="button" disabled={!ready || (mode !== "Price" && !relativeScales)}
            aria-label={mode === "%" ? "Percentage scale" : mode === "Log" ? "Log scale" : "Price scale"}
            aria-pressed={mode === (relativeScales ? scaleMode : "Price")} onClick={() => changeScale(mode)}>{mode}</button>)}
        </div>
      </div>
    </>
  );
}
