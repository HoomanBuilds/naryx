"use client";

import { isAddress } from "@solana/addresses";
import type { SolanaLiquidityHistory, SolanaLiquidityPools, WorkspaceEquity, WorkspaceFeed } from "@naryx/sdk";
import { ColorType, createChart, CandlestickSeries, HistogramSeries, type UTCTimestamp } from "lightweight-charts";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { CHART_COLORS } from "../pro/chart-colors";
import { useMarketWorkspace } from "./use-market-workspace";
import styles from "./solana-liquidity-view.module.css";

const SOL = "So11111111111111111111111111111111111111112";
const PATH = "/v1/workspace/solana-liquidity";
const FEATURED = ["AAPLx", "TSLAx", "SPYx", "NVDAx"];
const usd = new Intl.NumberFormat("en", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
const compactUsd = new Intl.NumberFormat("en", { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 2 });
const price = new Intl.NumberFormat("en", { style: "currency", currency: "USD", maximumFractionDigits: 8 });
const percent = new Intl.NumberFormat("en", { style: "percent", maximumFractionDigits: 3 });

function positive(value: string): number | null {
  return /^\d{1,8}(?:\.\d{1,4})?$/.test(value) && Number(value) > 0 ? Number(value) : null;
}

function HistoryChart({ candles }: { candles: SolanaLiquidityHistory["candles"] }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!host.current) return;
    const chart = createChart(host.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: CHART_COLORS.background }, textColor: CHART_COLORS.text, attributionLogo: true },
      timeScale: { timeVisible: true, secondsVisible: false },
      grid: { vertLines: { color: CHART_COLORS.grid }, horzLines: { color: CHART_COLORS.grid } },
      localization: { priceFormatter: price.format },
      rightPriceScale: { scaleMargins: { top: 0.08, bottom: 0.24 } },
    });
    const series = chart.addSeries(CandlestickSeries, {
      upColor: CHART_COLORS.up, downColor: CHART_COLORS.down, wickUpColor: CHART_COLORS.up, wickDownColor: CHART_COLORS.down, borderVisible: false,
    });
    const volume = chart.addSeries(HistogramSeries, { priceScaleId: "volume", lastValueVisible: false, priceLineVisible: false, priceFormat: { type: "volume" } });
    volume.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    series.setData(candles.map(({ startsAtMs, open, high, low, close }) => ({ time: startsAtMs / 1_000 as UTCTimestamp, open, high, low, close })));
    volume.setData(candles.map((bar) => ({ time: bar.startsAtMs / 1_000 as UTCTimestamp, value: bar.volumeUsd,
      color: bar.close >= bar.open ? CHART_COLORS.upVolume : CHART_COLORS.downVolume })));
    chart.timeScale().fitContent();
    return () => chart.remove();
  }, [candles]);
  return <div ref={host} className={styles.chart} role="img" aria-label="Hourly pool candlesticks and volume in US dollars" />;
}

function Attribution({ source }: { source?: SolanaLiquidityPools["source"] }) {
  return source === "GeckoTerminal"
    ? <a href="https://www.geckoterminal.com/" target="_blank" rel="noreferrer">Data by GeckoTerminal, a CoinGecko product</a>
    : <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">Data by CoinGecko API</a>;
}

export function SolanaLiquidityView({ baseUrl, initialMint }: { baseUrl: string | null; initialMint: string | null }) {
  const [mint, setMint] = useState(initialMint && isAddress(initialMint) ? initialMint : SOL);
  const [input, setInput] = useState(mint);
  const [inputError, setInputError] = useState(false);
  const [poolAddress, setPoolAddress] = useState<string | null>(null);
  const [notional, setNotional] = useState("10000");
  const [budget, setBudget] = useState("200");
  const [reserveLimit, setReserveLimit] = useState("1");
  const catalogue = useMarketWorkspace<WorkspaceFeed<WorkspaceEquity>>(baseUrl, "/v1/workspace/equities", 300_000);
  const featured = useMemo(() => FEATURED.flatMap((symbol) => {
    const asset = catalogue.data?.entries.find((item) => item.symbol === symbol);
    const address = asset?.deployments.find((item) => item.network.toLowerCase() === "solana")?.address;
    return address && isAddress(address) ? [{ symbol, address }] : [];
  }), [catalogue.data]);
  const pools = useMarketWorkspace<SolanaLiquidityPools>(baseUrl, `${PATH}/pools?${new URLSearchParams({ mint })}`, 60_000);
  const pool = pools.data?.pools.find(({ address }) => poolAddress === address) ?? pools.data?.pools[0];
  const history = useMarketWorkspace<SolanaLiquidityHistory>(baseUrl, pool ? `${PATH}/history?${new URLSearchParams({ mint, pool: pool.address })}` : null, 120_000);
  const amount = positive(notional), riskBudget = positive(budget), shareCap = positive(reserveLimit);
  const share = amount !== null && pool ? amount / pool.reservesUsd : null;
  const drop = history.data?.worstDropBps == null || history.error ? null : history.data.worstDropBps / 10_000;
  const loss = amount === null || drop === null ? null : amount * drop;
  const reserveCap = shareCap !== null && shareCap <= 100 ? shareCap / 100 : null;
  const reserveBound = pool && reserveCap !== null && !pools.error ? pool.reservesUsd * reserveCap : null;
  const maximum = reserveBound !== null && riskBudget !== null && drop !== null
    ? Math.min(reserveBound, drop === 0 ? reserveBound : riskBudget / drop) : null;
  const within = amount === null || maximum === null ? null : amount <= maximum;
  const symbol = mint === SOL ? "SOL" : featured.find(({ address }) => address === mint)?.symbol ?? "Token";

  function choose(address: string) {
    setMint(address);
    setInput(address);
    setInputError(false);
    setPoolAddress(null);
  }

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const address = input.trim();
    if (isAddress(address)) choose(address);
    else setInputError(true);
  }

  return <section className={styles.workspace} aria-labelledby="liquidity-title">
    <header className={styles.intro}>
      <div><h2 id="liquidity-title">Solana Liquidity Check</h2><p>Compare DEX pools and stress-test a planned buy against your own limits.</p></div>
      <div className={styles.source}><span>Solana mainnet data</span><Attribution source={pools.data?.source} /></div>
    </header>
    <div className={styles.controls}>
      <div className={styles.assets} role="group" aria-label="Featured tokens">
        {[{ symbol: "SOL", address: SOL }, ...featured].map((asset) => <button key={asset.address} type="button" onClick={() => choose(asset.address)}
          aria-pressed={asset.address === mint}>{asset.symbol}</button>)}
      </div>
      <form onSubmit={search} className={styles.search}>
        <label><span>Token mint</span><input value={input} onChange={(event) => { setInput(event.target.value); setInputError(false); }}
          spellCheck={false} autoComplete="off" maxLength={44} aria-invalid={inputError || undefined} /></label>
        <button type="submit">Find pools</button>
      </form>
    </div>
    {inputError ? <p role="alert" className={styles.notice}>Enter a valid Solana mint address.</p> : null}
    <div className={styles.layout}>
      <section className={styles.poolPane} aria-labelledby="liquidity-pools">
        <div className={styles.heading}><h3 id="liquidity-pools">{symbol} pools</h3><a href={`https://solscan.io/token/${mint}`} target="_blank" rel="noreferrer">Verify mint</a></div>
        {pools.error ? <p className={styles.notice} role="status">{pools.data ? "Showing the last pool snapshot." : "Pool data is currently unavailable."}</p>
          : pools.loading ? <p className={styles.notice} role="status">Reading Solana pools</p> : null}
        {pools.data ? <div className={styles.tableWrap}><table className={styles.table}>
          <thead><tr><th scope="col">Pool</th><th scope="col">Reserves</th><th scope="col">24h volume</th></tr></thead>
          <tbody>{pools.data.pools.map((row) => <tr key={row.address} data-selected={row.address === pool?.address || undefined}>
            <td><button type="button" aria-pressed={row.address === pool?.address} onClick={() => setPoolAddress(row.address)}>
              <strong>{row.name}</strong><span>{row.dex}</span></button></td>
            <td>{compactUsd.format(row.reservesUsd)}</td><td>{row.volume24hUsd === null ? "-" : compactUsd.format(row.volume24hUsd)}</td>
          </tr>)}</tbody>
        </table>
        {pools.data.pools.length === 0 ? <p className={styles.notice}>No USDC or wrapped SOL pools were found among the top results.</p> : null}
        </div> : null}
        {pools.data ? <div className={styles.foot}>Top pools paired with USDC or wrapped SOL, ordered by daily volume.</div> : null}
      </section>
      <section className={styles.chartPane} aria-labelledby="liquidity-history">
        <div className={styles.heading}><h3 id="liquidity-history">{pool?.name ?? "Pool history"}</h3>
          {pool ? <a href={`https://solscan.io/account/${pool.address}`} target="_blank" rel="noreferrer">Verify pool</a> : null}</div>
        {pool ? <dl className={styles.stats}>
          <div><dt>Pool price</dt><dd>{pool.priceUsd && pool.priceUsd > 0 ? price.format(pool.priceUsd) : "-"}</dd></div>
          <div><dt>Worst hourly drop</dt><dd className={styles.down}>{drop === null ? "-" : percent.format(drop)}</dd></div>
          <div><dt>Hours observed</dt><dd>{history.data ? `${history.data.hoursObserved} / 24` : "-"}</dd></div>
        </dl> : null}
        {history.data?.candles.length ? <HistoryChart candles={history.data.candles} /> : <p className={styles.notice} role="status">
          {history.loading ? "Loading hourly candles" : history.error ? "Pool history is unavailable." : "Choose a pool with candle history."}</p>}
        {history.error && history.data?.candles.length ? <p className={styles.notice}>Showing the last candle snapshot. Sizing is paused.</p> : null}
        <div className={styles.foot}>Hourly price and volume in USD. Downside uses the last 24 completed hours.</div>
      </section>
      <aside className={styles.ticket} aria-labelledby="liquidity-sizing">
        <div className={styles.heading}><h3 id="liquidity-sizing">Position sizing</h3><span>Simulation</span></div>
        <div className={styles.ticketBody}>
          <label className={styles.field}><span>Planned buy</span><input value={notional} inputMode="decimal" maxLength={13} onChange={(e) => setNotional(e.target.value)} /><small>USD</small></label>
          <label className={styles.field}><span>Stress-loss budget</span><input value={budget} inputMode="decimal" maxLength={13} onChange={(e) => setBudget(e.target.value)} /><small>USD</small></label>
          <label className={styles.field}><span>Reserve share limit</span><input value={reserveLimit} inputMode="decimal" maxLength={8} onChange={(e) => setReserveLimit(e.target.value)} /><small>%</small></label>
          {amount === null || riskBudget === null || reserveCap === null ? <p className={styles.notice}>Use positive amounts and a reserve limit up to 100%.</p> : null}
          <dl className={styles.results}>
            <div><dt>Share of pool reserves</dt><dd>{share === null ? "-" : percent.format(share)}</dd></div>
            <div><dt>Loss in observed stress</dt><dd>{loss === null ? "-" : usd.format(loss)}</dd></div>
            <div><dt>Size within your limits</dt><dd>{maximum === null ? "-" : usd.format(Math.floor(maximum * 100) / 100)}</dd></div>
          </dl>
          {within === null ? <p className={styles.verdict} role="status">{history.data && drop === null ? "Insufficient recent history for sizing" : "Waiting for both limits and pool data"}</p>
            : <p className={styles.verdict} data-within={within} role="status">{within ? "Within your scenario limits" : "Exceeds your scenario limits"}</p>}
          <details className={styles.method}><summary>How sizing works</summary>
            <p>Stress loss applies the largest observed drop from one hourly close to the next hour’s low. It uses consecutive completed candles and needs at least 12 observations in 24 hours. The size limit is the smaller of the budget-derived size and your chosen share of pool reserves.</p>
            <p>Pool reserves describe total value held in a pool. Execution depth, fees, slippage and future losses can differ from this scenario.</p>
          </details>
        </div>
      </aside>
    </div>
  </section>;
}
