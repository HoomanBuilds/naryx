"use client";

import type {
  WorkspaceEvent, WorkspaceEventList, WorkspaceFeed, WorkspaceHeadline, WorkspaceOutcomeDepth,
  WorkspaceOutcomeMarket, WorkspaceOutcomeObservation,
  WorkspacePerpContext,
} from "@naryx/sdk";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useRef, useState } from "react";
import { formatUnits } from "viem";
import { usePersistedFlag, usePersistedSetting } from "../persisted-setting";
import { useTerminal } from "../shell/terminal-context";
import { EventOddsChart } from "./event-odds-chart";
import { MAX_WATCHED_EVENTS, updateEventWatchlist, useEventWatchlist } from "./event-watchlist";
import { PredictDevnetTrading, PredictEventProtection } from "./predict-devnet-trading";
import { EventAlertControls } from "./prediction-alerts";
import { EventTriggerActions } from "./event-trigger-actions";
import { PortfolioProtectionScenario } from "./portfolio-event-context";
import { useMarketWorkspace } from "./use-market-workspace";
import layout from "./pages.module.css";
import styles from "./market-workspace.module.css";
import events from "./events-view.module.css";
import sectionStyles from "./workspace-sections.module.css";
import { useWorkspaceHash } from "./workspace-sections";

const EVENT_VIEWS = [
  ["calendar", "Release calendar", "Find scheduled economic releases and set reminders.", "/events"],
  ["predictions", "Prediction markets", "Explore outcome prices, history, and order books.", "/events?view=predictions"],
  ["trading", "Devnet trading", "Trade outcomes or provide liquidity on Solana Devnet.", "/events?view=trading"],
] as const;
type EventView = typeof EVENT_VIEWS[number][0];

const CATEGORIES = ["all", "finance", "economics", "crypto", "tech", "sports", "politics", "culture"] as const;
const LABELS = { all: "All events", finance: "Equities & finance", economics: "Macro", crypto: "Crypto", tech: "Technology", sports: "Sports", politics: "Politics", culture: "Culture" };
type Category = typeof CATEGORIES[number];
type MarketDetail = { market: WorkspaceOutcomeMarket | null; depth: WorkspaceOutcomeDepth | null;
  historyToken: string | null; recordedTimesMs?: readonly number[] };
type RecordedBook = { snapshot: { observedAtMs: number; depth: WorkspaceOutcomeDepth;
  market: Pick<WorkspaceOutcomeMarket, "provider" | "buyYesMicros" | "sellYesMicros" | "buyNoMicros" | "sellNoMicros"> } | null };

const date = (value: number | null) => value === null ? "Unpublished" : new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const price = (value: number | null) => value === null ? "Unavailable" : `${(value / 10_000).toLocaleString(undefined, { maximumFractionDigits: 4 })} cents`;

function WatchToggle({ event }: { event: WorkspaceEvent }) {
  const watchlist = useEventWatchlist();
  const saved = watchlist.some((row) => row.id === event.id);
  return <button type="button" aria-pressed={saved} disabled={!saved && watchlist.length >= MAX_WATCHED_EVENTS} onClick={() => updateEventWatchlist(event)}>{saved ? "Watching" : "Watch event"}</button>;
}

function EventRow({ item, active, watched, select }: { item: WorkspaceEvent; active: boolean; watched: boolean; select: () => void }) {
  return (
    <button type="button" className={styles.eventRow} aria-pressed={active} onClick={select}>
      <span><strong>{item.title}</strong><small>{item.source} {watched ? " / Watching" : ""}</small></span>
      <time>{date(item.releaseAtMs ?? item.closeAtMs)}</time>
    </button>
  );
}

function HeadlinePanel({ baseUrl, symbol, asOf = null }: { baseUrl: string | null; symbol: string | null; asOf?: number | null }) {
  const reference = symbol === null ? null : encodeURIComponent(symbol);
  const news = useMarketWorkspace<{ feed: WorkspaceFeed<WorkspaceHeadline> | null }>(baseUrl, reference === null ? null : `/v1/workspace/headlines/${reference}`, 60_000);
  const filings = useMarketWorkspace<WorkspaceFeed<WorkspaceHeadline>>(baseUrl, reference === null ? null : `/v1/workspace/filings/${reference}`, 300_000);
  if (!symbol) return null;
  const visible = [...(news.data?.feed?.entries ?? []), ...(filings.data?.entries ?? [])]
    .filter((item) => asOf === null || (item.publishedAtMs !== null && item.publishedAtMs <= asOf))
    .sort((a, b) => (b.publishedAtMs ?? 0) - (a.publishedAtMs ?? 0));
  return (
    <section className={styles.panel} aria-labelledby="headline-title">
      <div className={styles.panelHead}><h2 id="headline-title">{symbol} company updates</h2>{asOf !== null ? <span>Available by {date(asOf)}</span> : null}</div>
      {news.loading || filings.loading ? <p className={styles.notice}>Loading company updates</p> : null}
      {news.error ? <p className={styles.notice}>Licensed headlines are unavailable.</p> : null}
      {filings.error ? <p className={styles.notice}>SEC filings are unavailable. <a href="https://www.sec.gov/edgar/search/" target="_blank" rel="noreferrer">Open EDGAR</a></p> : null}
      {!visible.length && !news.loading && !filings.loading && (news.data?.feed || filings.data) ? <p className={styles.notice}>No updates in this window.</p> : null}
      {visible.map((headline) => (
        <a className={styles.headline} href={headline.url} key={headline.url} target="_blank" rel="noreferrer">
          <strong>{headline.title}</strong><small>{headline.source} / {headline.source === "SEC EDGAR" ? "Accepted " : ""}{date(headline.publishedAtMs)}</small>
        </a>
      ))}
    </section>
  );
}

function OfficialPublications({ baseUrl, asOf = null }: { baseUrl: string | null; asOf?: number | null }) {
  const { data, loading, error } = useMarketWorkspace<{ entries: WorkspaceHeadline[]; unavailableFeeds: number }>(baseUrl, "/v1/workspace/official-publications", 120_000);
  const visible = (data?.entries ?? []).filter((entry) => entry.publishedAtMs !== null && (asOf === null || entry.publishedAtMs <= asOf)).slice(0, 8);
  return <section className={styles.panel} aria-labelledby="macro-publications">
    <div className={styles.panelHead}><h2 id="macro-publications">Official macro publications</h2>{asOf !== null ? <span>Published by {date(asOf)}</span> : null}</div>
    {loading ? <p className={styles.notice}>Reading publication feeds</p> : null}
    {error || data?.unavailableFeeds ? <p className={styles.notice}>Some official publication feeds are unavailable.</p> : null}
    {data && !visible.length ? <p className={styles.caption}>No dated releases from these feeds in the selected view.</p> : null}
    {visible.map((entry) => <a key={entry.url} className={styles.headline} href={entry.url} target="_blank" rel="noreferrer">
      <strong>{entry.title}</strong><small>{entry.source} / {date(entry.publishedAtMs)}</small>
    </a>)}
  </section>;
}

function Ticket({ baseUrl, market, eventId, depth }: { baseUrl: string | null; market: WorkspaceOutcomeMarket; eventId: string; depth: WorkspaceOutcomeDepth | null }) {
  const [side, setSide] = useState<"yes" | "no">("yes");
  const [scenario, setScenario] = usePersistedSetting("events.ticket", "outcome", ["outcome", "protection"] as const);
  const [contracts, setContracts] = useState("100");
  const [loss, setLoss] = useState("200");
  const ask = side === "yes" ? market.buyYesMicros : market.buyNoMicros;
  const size = /^\d{1,7}$/.test(contracts) ? Number(contracts) : 0;
  const modeledLoss = /^\d{1,9}(?:\.\d{1,2})?$/.test(loss) ? Number(loss) : null;
  const indicativeCost = ask === null || size <= 0 ? null : size * ask / 1_000_000;
  const usd = (value: number) => value.toLocaleString("en-US", { style: "currency", currency: "USD" });

  return (
    <aside className={`${styles.panel} ${styles.ticket}`} aria-label="Outcome payoff preview">
      <div className={styles.segments}>
        <button type="button" aria-pressed={scenario === "outcome"} onClick={() => setScenario("outcome")}>Outcome</button>
        <button type="button" aria-pressed={scenario === "protection"} onClick={() => setScenario("protection")}>Protection</button>
      </div>
      <h2>Payoff preview</h2>
      <div className={styles.segments}>
        <button type="button" aria-pressed={side === "yes"} onClick={() => setSide("yes")}>YES {price(market.buyYesMicros)}</button>
        <button type="button" aria-pressed={side === "no"} onClick={() => setSide("no")}>NO {price(market.buyNoMicros)}</button>
      </div>
      <label className={styles.field}>Contracts <input value={contracts} inputMode="numeric" maxLength={7} onChange={(e) => setContracts(e.target.value)} /></label>
      {scenario === "protection" ? <label className={styles.field}>Loss without protection (USD) <input value={loss} inputMode="decimal" maxLength={12} onChange={(e) => setLoss(e.target.value)} /></label> : null}
      {scenario === "protection" ? <PortfolioProtectionScenario baseUrl={baseUrl} onUseLoss={setLoss} /> : null}
      <dl className={styles.metrics}>
        <div><dt>Indicative premium</dt><dd>{indicativeCost === null ? "Unavailable" : usd(indicativeCost)}</dd></div>
        <div><dt>Gross payout if {side.toUpperCase()} wins</dt><dd>{size > 0 ? usd(size) : "Enter size"}</dd></div>
        <div><dt>Gross payout otherwise</dt><dd>{usd(0)}</dd></div>
        {scenario === "protection" && modeledLoss !== null && indicativeCost !== null ? <>
          <div><dt>Estimated loss if the hedge pays</dt><dd>{usd(modeledLoss + indicativeCost - size)}</dd></div>
          <div><dt>Estimated loss if the hedge misses</dt><dd>{usd(modeledLoss + indicativeCost)}</dd></div>
        </> : null}
      </dl>
      <p className={styles.caption}>Estimates use the reference price before fees and market impact. {depth ? "See observed bid sizes in the order book." : "Order-book depth is unavailable."}</p>
      {scenario === "protection" ? <PredictEventProtection baseUrl={baseUrl} eventId={eventId} marketId={market.id} side={side} loss={loss} /> : null}
    </aside>
  );
}

function RecordedSellEstimate({ depth }: { depth: WorkspaceOutcomeDepth | null }) {
  const [side, selectSide] = useState<"yes" | "no">("yes");
  const [size, setSize] = useState("100");
  const scale = BigInt(1_000_000);
  const requested = /^\d{1,7}$/.test(size) ? BigInt(size) * scale : BigInt(0);
  let remaining = requested;
  let proceeds = BigInt(0);
  for (const level of depth?.[side] ?? []) {
    if (remaining === BigInt(0)) break;
    if (!Number.isSafeInteger(level.priceMicros) || level.priceMicros < 0 || level.priceMicros > 1_000_000
      || !/^\d{1,18}(?:\.\d{1,6})?$/.test(level.contracts)) continue;
    const [whole, fraction = ""] = level.contracts.split(".");
    const available = BigInt(whole! + fraction.padEnd(6, "0"));
    const matched = remaining < available ? remaining : available;
    remaining -= matched;
    proceeds += matched * BigInt(level.priceMicros);
  }
  return <aside className={`${styles.panel} ${styles.ticket}`} aria-label="Historical order estimate">
    <h2>Estimate a historical sell</h2>
    <div className={styles.segments}>
      <button type="button" aria-pressed={side === "yes"} onClick={() => selectSide("yes")}>YES</button>
      <button type="button" aria-pressed={side === "no"} onClick={() => selectSide("no")}>NO</button>
    </div>
    <label className={styles.field}>Contracts <input value={size} onChange={(event) => setSize(event.target.value)} inputMode="numeric" maxLength={7} /></label>
    {!depth ? <p className={styles.notice}>Select a time with a recorded order book.</p> : requested === BigInt(0) ? <p className={styles.notice}>Enter a positive number of contracts.</p>
      : <dl className={styles.metrics}>
        <div><dt>Estimated fill</dt><dd>{formatUnits(requested - remaining, 6)}</dd></div>
        <div><dt>Contracts left unfilled</dt><dd>{formatUnits(remaining, 6)}</dd></div>
        <div><dt>Estimated proceeds before fees</dt><dd>${formatUnits(proceeds / scale, 6)}</dd></div>
      </dl>}
    <p className={styles.caption}>The estimate walks the retained bids from highest to lowest. Queue changes, latency and fees are outside this estimate.</p>
  </aside>;
}

function OutcomeDetail({ baseUrl, item, eventId, releaseAtMs, perpSymbol, newsSymbol, macro }: { baseUrl: string | null; item: WorkspaceOutcomeMarket; eventId: string; releaseAtMs: number | null; perpSymbol: string | null; newsSymbol: string | null; macro: boolean }) {
  const { data, error } = useMarketWorkspace<MarketDetail>(baseUrl, `/v1/workspace/markets/${encodeURIComponent(item.id)}`, 18_000);
  const token = data?.historyToken;
  const history = useMarketWorkspace<WorkspaceFeed<WorkspaceOutcomeObservation>>(baseUrl, token ? `/v1/workspace/odds-history/${token}` : null, 120_000);
  const market = data?.market ?? item;
  const depth = data?.depth ?? null;
  const { data: context } = useMarketWorkspace<WorkspacePerpContext>(baseUrl, perpSymbol ? `/v1/workspace/perps/${encodeURIComponent(perpSymbol)}` : null, 60_000);
  const candles = context?.candles?.entries ?? [];
  const odds = history.data?.entries ?? [];
  const [replayAt, setReplayAt] = useState<number | null>(null);
  const recorded = useMarketWorkspace<RecordedBook>(baseUrl, replayAt === null ? null : `/v1/workspace/event-books/${encodeURIComponent(item.id)}?at=${replayAt}`, 60_000);
  const historical = replayAt === null ? null : recorded.data?.snapshot ?? null;
  const displayedDepth = replayAt === null ? depth : historical?.depth ?? null;
  const displayedQuote = replayAt === null ? market : historical?.market ?? null;
  const captures = data?.recordedTimesMs ?? [];
  return (
    <div className={events.detailGrid}>
      <section className={`${styles.panel} ${events.market}`} aria-label="Odds history">
        <div className={styles.panelHead}><h2>Odds history</h2><span>{market.provider} / {replayAt === null ? market.status : "Replay"}</span></div>
        <dl className={styles.stats}>
          <div><dt>YES bid / ask</dt><dd>{price(displayedQuote?.sellYesMicros ?? null)} / {price(displayedQuote?.buyYesMicros ?? null)}</dd></div>
          <div><dt>NO bid / ask</dt><dd>{price(displayedQuote?.sellNoMicros ?? null)} / {price(displayedQuote?.buyNoMicros ?? null)}</dd></div>
          {replayAt === null ? <div><dt>Trade cutoff</dt><dd>{date(market.closeAtMs)}</dd></div> : null}
          {market.result && (replayAt === null || (market.resolvedAtMs !== null && market.resolvedAtMs <= replayAt))
            ? <div><dt>Resolved {date(market.resolvedAtMs)}</dt><dd>{market.result.toUpperCase()}</dd></div> : null}
        </dl>
        {error ? <p className={styles.notice} role="status">Live detail unavailable. Showing the last available market context.</p> : null}
        {odds.length > 0 || candles.length > 0 ? <>
          <EventOddsChart observations={odds} candles={candles} cursor={replayAt} onReplay={setReplayAt} />
          {candles.length > 0 ? <p className={styles.caption}>Reference price: {context?.market.symbol} perp, finalized hourly candles. Sources {Array.from(new Set(candles.map((bar) => bar.source))).join(", ")}.</p> : null}
          {history.data ? <p className={styles.caption}>Historical YES prices from {history.data.source}. Updated {date(history.data.observedAtMs)}.</p> : null}
        </> : <p className={styles.notice}>{history.loading ? "Loading odds history" : "Historical odds are unavailable for this outcome."}</p>}
      </section>
      <div className={events.ticket}>
        {replayAt === null ? <Ticket baseUrl={baseUrl} market={market} eventId={eventId} depth={depth} />
          : <RecordedSellEstimate depth={displayedDepth} />}
      </div>
      <div className={events.details}>
        <section className={styles.panel} aria-label="Resolution and alerts">
          <details className={styles.rules}>
            <summary>{replayAt === null ? "Resolution rules" : "Current resolution rules"}</summary>
            <p>{market.rules ?? "The provider has not published rules for this outcome."}</p>
          </details>
          {replayAt === null ? <EventAlertControls id={market.id} title={market.title} releaseAtMs={null} eventId={eventId} /> : null}
          {replayAt === null ? <EventTriggerActions eventId={eventId} market={market} releaseAtMs={releaseAtMs} /> : null}
        </section>
        <section className={styles.panel}>
          <div className={styles.panelHead}><h2>{replayAt === null ? "Order book" : "Recorded order book"}</h2>
            {displayedDepth ? <span>Observed {date(historical?.observedAtMs ?? displayedDepth.observedAtMs)}</span> : null}</div>
          {captures.length > 0 || replayAt !== null ? <label className={`${styles.field} ${events.bookTime}`}>Order book time <select value={replayAt ?? "live"}
            onChange={(event) => setReplayAt(event.target.value === "live" ? null : Number(event.target.value))}>
            <option value="live">Live</option>
            {replayAt !== null && !captures.includes(replayAt) ? <option value={replayAt}>{date(replayAt)} (chart)</option> : null}
            {captures.map((at) => <option value={at} key={at}>{date(at)}</option>)}
          </select></label> : null}
          {displayedDepth ? <div className={styles.books}>
            {(["yes", "no"] as const).map((side) => <div key={side}>
              <table><caption>{side.toUpperCase()} bids</caption>
                <thead><tr><th>Price</th><th>Contracts</th></tr></thead>
                <tbody>{displayedDepth[side].length ? displayedDepth[side].map((level) => (
                  <tr key={level.priceMicros}><td>{price(level.priceMicros)}</td><td>{level.contracts}</td></tr>
                )) : <tr><td colSpan={2}>No resting bids</td></tr>}</tbody>
              </table>
            </div>)}
          </div> : <p className={styles.notice}>{replayAt === null ? "Order-book depth is unavailable."
            : recorded.loading ? "Loading the recorded book."
              : recorded.error ? "Recorded depth is unavailable."
                : "No order book was recorded in the 30 minutes before this replay time."}</p>}
        </section>
        <HeadlinePanel baseUrl={baseUrl} symbol={newsSymbol} asOf={replayAt} />
        {macro ? <OfficialPublications baseUrl={baseUrl} asOf={replayAt} /> : null}
      </div>
    </div>
  );
}

function EventDetail({ baseUrl, event, perpSymbol, newsSymbol, initialOutcome }: { baseUrl: string | null; event: WorkspaceEvent; perpSymbol: string | null; newsSymbol: string | null; initialOutcome: string | null }) {
  const [selectedId, select] = useState(initialOutcome);
  const market = selectedId === null ? event.markets[0] : event.markets.find((entry) => entry.id === selectedId);
  const series = event.source === "Bureau of Labor Statistics" ? event.title.startsWith("Consumer Price Index") ? "cpi"
    : event.title.startsWith("Employment Situation") ? "employment" : undefined : undefined;
  return (
    <section className={styles.selected} aria-label="Selected event">
      <header className={styles.eventHeader}>
        <div><p>{event.category} / {event.source}</p><h2>{event.title}</h2>
          <p>{event.releaseAtMs === null ? `Event market close ${date(event.closeAtMs)}` : `Scheduled release ${date(event.releaseAtMs)}`}</p></div>
        <div className={styles.actionRow}><a href={event.sourceUrl} target="_blank" rel="noreferrer">Source</a><WatchToggle event={event} /></div>
      </header>
      {market ? <>
        <label className={styles.marketSelect}>Outcome <select value={market.id} onChange={(e) => select(e.target.value)}>
          {event.markets.map((entry) => <option key={entry.id} value={entry.id}>{entry.title}</option>)}
        </select></label>
        <OutcomeDetail key={market.id} baseUrl={baseUrl} item={market} eventId={event.id} releaseAtMs={event.releaseAtMs ?? null} perpSymbol={perpSymbol} newsSymbol={newsSymbol} macro={event.category === "economics"} />
      </> : selectedId !== null ? <div className={styles.actionRow}><span>The requested outcome is unavailable.</span><button type="button" onClick={() => select(null)}>Browse outcomes</button></div> : <>
        <p className={styles.notice}>This is a scheduled release. The source provides its confirmed schedule and publication.</p>
        {event.releaseAtMs !== null ? <EventAlertControls id={event.id} title={event.title} releaseAtMs={event.releaseAtMs} eventId={event.id} {...(series ? { series } : {})} /> : null}
        {event.category === "economics" ? <OfficialPublications baseUrl={baseUrl} /> : null}
      </>}
    </section>
  );
}

export function EventsView() {
  const { publicApiBaseUrl } = useTerminal();
  const params = useSearchParams();
  const hash = useWorkspaceHash();
  const rawSymbol = params.get("symbol")?.toUpperCase() ?? "";
  const initialSymbol = /^[A-Z0-9.-]{1,16}$/.test(rawSymbol) ? rawSymbol : null;
  const rawEvent = params.get("event") ?? "";
  const initialEvent = /^[A-Za-z0-9_:-]{1,128}$/.test(rawEvent) ? rawEvent : null;
  const rawOutcome = params.get("outcome") ?? "";
  const initialOutcome = /^[A-Za-z0-9_:-]{1,128}$/.test(rawOutcome) ? rawOutcome : null;
  const rawPerp = params.get("perp") ?? "";
  const perpSymbol = /^[A-Za-z0-9_.:-]{1,32}$/.test(rawPerp) ? rawPerp : initialSymbol;
  const rawPredict = params.get("predict") ?? "";
  const initialMarket = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(rawPredict) ? rawPredict : null;
  const initialLiquidity = params.get("predictView") === "liquidity";
  const initialCategory = CATEGORIES.find((entry) => entry === params.get("category")) ?? "all";
  const requested = EVENT_VIEWS.find(([id]) => id === params.get("view"))?.[0];
  const view = requested ?? (initialMarket || initialLiquidity || hash === "#predict-devnet" ? "trading"
    : initialOutcome || (initialSymbol && initialCategory !== "economics") || (initialCategory !== "all" && initialCategory !== "economics") ? "predictions" : "calendar");
  const description = EVENT_VIEWS.find(([id]) => id === view)?.[2];

  return <main className={layout.page}>
    <div className={layout.pageHead}><div><h1>Events</h1><p>{description}</p></div></div>
    <nav className={sectionStyles.tabs} aria-label="Event views">
      {EVENT_VIEWS.map(([id, label, , href]) => <Link key={id} href={href} aria-current={id === view ? "page" : undefined}>{label}</Link>)}
    </nav>
    {view === "trading" ? <PredictDevnetTrading key={`${initialMarket}:${initialLiquidity}:${initialEvent}`} baseUrl={publicApiBaseUrl}
      referenceEventId={initialEvent} initialMarket={initialMarket} initialLiquidity={initialLiquidity} />
      : <EventsWorkspace key={`${view}:${initialSymbol}:${initialEvent}:${initialOutcome}:${perpSymbol}:${initialCategory}`}
        baseUrl={publicApiBaseUrl} view={view} initialSymbol={initialSymbol} initialEvent={initialEvent} initialOutcome={initialOutcome}
        perpSymbol={perpSymbol} initialCategory={view === "calendar" ? "economics" : initialCategory} />}
  </main>;
}

function EventsWorkspace({ baseUrl, view, initialSymbol, initialEvent, initialOutcome, perpSymbol, initialCategory }: { baseUrl: string | null;
  view: Exclude<EventView, "trading">; initialSymbol: string | null; initialEvent: string | null; initialOutcome: string | null;
  perpSymbol: string | null; initialCategory: Category }) {
  const [category, setCategory] = useState<Category>(initialCategory);
  const [input, setInput] = useState(initialSymbol ?? "");
  const [query, setQuery] = useState(initialSymbol ?? "");
  const [selected, select] = useState<string | null>(initialEvent);
  const [browsing, setBrowsing] = useState(false);
  const calendarToggle = useRef<HTMLButtonElement>(null);
  function selectEvent(id: string) {
    select(id);
    setBrowsing(false);
    calendarToggle.current?.focus();
  }
  const [watchedOnly, setWatchedOnly] = usePersistedFlag("events.watchedOnly", false);
  const watchlist = useEventWatchlist();
  const watchedIds = new Set(watchlist.map((row) => row.id));
  const request = new URLSearchParams({ category, query });
  const { data, loading, error } = useMarketWorkspace<WorkspaceEventList>(baseUrl, `/v1/workspace/events?${request}`, 30_000);
  const predictions = view === "predictions" ? data?.predictions?.entries ?? [] : [];
  const calendar = view === "calendar" ? (data?.calendar?.entries ?? []).filter((entry) => (
    query === "" || entry.title.toLowerCase().includes(query.toLowerCase())
  )) : [];
  const selectedId = selected ?? (watchedOnly ? watchlist[0]?.id : undefined);
  const listed = [...predictions, ...calendar].find((entry) => entry.id === selectedId);
  const lookup = useMarketWorkspace<{ event: WorkspaceEvent | null }>(baseUrl, selectedId !== undefined && !listed ? `/v1/workspace/events/${encodeURIComponent(selectedId)}` : null, 45_000);
  const item = selectedId === undefined ? watchedOnly ? undefined : predictions[0] ?? calendar[0] : listed ?? lookup.data?.event ?? undefined;
  const [newsSymbol, setNewsSymbol] = useState(initialSymbol ?? "");
  const symbol = /^[A-Z0-9.-]{1,16}$/.test(newsSymbol) ? newsSymbol : null;

  return (
      <div className={events.workspace}>
        <nav className={`${styles.panel} ${events.calendar}`} aria-label={view === "calendar" ? "Release calendar" : "Prediction markets"}>
          {item ? <button ref={calendarToggle} className={events.calendarToggle} type="button" aria-controls="event-calendar-controls"
            aria-expanded={browsing} onClick={() => setBrowsing((open) => !open)}>
            {browsing ? "Hide events" : "Browse events"}
          </button> : null}
          <div id="event-calendar-controls" className={events.calendarControls} data-open={browsing || item === undefined}>
            <form className={events.filters} onSubmit={(e) => { e.preventDefault(); setQuery(input.trim()); select(null); }}>
              <div className={events.search}>
                <input type="search" aria-label="Search events" disabled={watchedOnly} value={input} maxLength={100} onChange={(e) => setInput(e.target.value)} placeholder="Search events" />
                <button type="submit" className={layout.ghost} disabled={watchedOnly}>Search</button>
              </div>
              {view === "predictions" ? <label className={styles.field}>Category <select disabled={watchedOnly} value={category} onChange={(e) => { setCategory(e.target.value as Category); select(null); }}>
                {CATEGORIES.map((value) => <option key={value} value={value}>{LABELS[value]}</option>)}
              </select></label> : null}
              <label className={styles.checkbox}><input type="checkbox" checked={watchedOnly} onChange={(e) => { setWatchedOnly(e.target.checked); select(null); }} /> Watching only</label>
            </form>
            <div className={events.eventList}>
              {watchedOnly ? <>
                {!watchlist.length ? <p className={styles.notice}>No watched events. Open an event to save it.</p> : null}
                {watchlist.map((row) => <div className={styles.watchItem} key={row.id}>
                  <button type="button" className={styles.eventRow} aria-pressed={selectedId === row.id} onClick={() => selectEvent(row.id)}>
                    <span><strong>{row.title ?? [...predictions, ...calendar].find((entry) => entry.id === row.id)?.title ?? "Saved event"}</strong>
                      {row.dateMs === null ? null : <small>{date(row.dateMs)}</small>}</span>
                  </button>
                  <button type="button" onClick={() => { updateEventWatchlist(row.id); if (selectedId === row.id) select(null); }}
                    aria-label={`Remove ${row.title ?? "saved event"} from watchlist`}>Remove</button>
                </div>)}
              </> : <>
                {error ? <p className={styles.notice} role="status">{error}</p> : null}
                {loading ? <p className={styles.notice} role="status">Loading market events</p> : null}
                {view === "predictions" && data?.predictions === null ? <p className={styles.notice}>Jupiter events are unavailable.</p> : null}
                {view === "calendar" && data?.calendar === null ? <p className={styles.notice}>The release calendar is unavailable.</p> : null}
                {!loading && !error && data && predictions.length + calendar.length === 0 ? <p className={styles.notice}>No matching events.</p> : null}
                {calendar.map((entry) => <EventRow key={entry.id} item={entry} active={entry.id === item?.id} watched={watchedIds.has(entry.id)} select={() => selectEvent(entry.id)} />)}
                {predictions.map((entry) => <EventRow key={entry.id} item={entry} active={entry.id === item?.id} watched={watchedIds.has(entry.id)} select={() => selectEvent(entry.id)} />)}
              </>}
            </div>
          </div>
        </nav>
        <div className={styles.detailMain}>
          {item ? <EventDetail key={`event:${item.id}`} baseUrl={baseUrl} event={item} perpSymbol={perpSymbol} newsSymbol={symbol} initialOutcome={item.id === initialEvent ? initialOutcome : null} />
            : <p className={styles.notice}>{selectedId === undefined ? "Select a listed event to see the details." : lookup.loading ? "Loading the requested event." : "The requested event is unavailable."}</p>}
          {view === "predictions" ? <details className={styles.rules}>
            <summary>Company news</summary>
            <div className={events.newsTools}>
              <label className={styles.field}>Ticker <input value={newsSymbol} onChange={(e) => setNewsSymbol(e.target.value.toUpperCase())} maxLength={16} placeholder="AVGO" /></label>
            </div>
            {!item?.markets.length ? <HeadlinePanel baseUrl={baseUrl} symbol={symbol} /> : null}
          </details> : null}
        </div>
      </div>
  );
}
