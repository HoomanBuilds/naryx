"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { WorkspaceOutcomeObservation } from "@naryx/sdk";
import { ColorType, createChart, LineSeries, type ISeriesApi, type UTCTimestamp } from "lightweight-charts";
import styles from "./market-workspace.module.css";

export function EventOddsChart({ observations }: { observations: readonly WorkspaceOutcomeObservation[] }) {
  const host = useRef<HTMLDivElement>(null);
  const series = useRef<ISeriesApi<"Line"> | null>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const index = cursor === null ? observations.length - 1 : Math.min(cursor, observations.length - 1);
  const sample = observations[index];
  const points = useMemo(() => Array.from(new Map(observations.slice(0, index + 1).map((item) => {
    const time = Math.floor(item.atMs / 1_000) as UTCTimestamp;
    return [time, { time, value: item.yesPriceMicros / 10_000 }] as const;
  })).values()), [observations, index]);

  useEffect(() => {
    if (host.current === null) return;
    const chart = createChart(host.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: "#101012" }, textColor: "#c2c1bd" },
      grid: { vertLines: { color: "#242427" }, horzLines: { color: "#242427" } },
      timeScale: { timeVisible: true, secondsVisible: false },
      localization: { priceFormatter: (value: number) => `${value.toFixed(1)}%` },
    });
    const line = chart.addSeries(LineSeries, { color: "#f2ef18", lineWidth: 2, priceLineVisible: false });
    series.current = line;
    return () => { series.current = null; chart.remove(); };
  }, []);

  useEffect(() => {
    series.current?.setData(points);
  }, [points]);

  return (
    <>
      <div ref={host} className={styles.oddsChart} aria-label="Historical YES price chart" />
      <div className={styles.replay}>
        <label><span>Replay observed odds</span><input type="range" min={0} max={Math.max(0, observations.length - 1)} value={Math.max(0, index)} onChange={(e) => setCursor(Number(e.target.value))} /></label>
        {sample ? <output>{new Date(sample.atMs).toLocaleString()} <strong>{(sample.yesPriceMicros / 10_000).toFixed(1)}%</strong></output> : null}
        {cursor !== null ? <button type="button" onClick={() => setCursor(null)}>Latest</button> : null}
      </div>
    </>
  );
}
