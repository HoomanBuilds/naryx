"use client";

import { InstrumentLogo } from "@/features/brand/instrument-logo";
import { EVM_CHAINS } from "@/features/wallet/evm-config";
import { useEvmWallet } from "@/features/wallet/evm-wallet";
import { useWalletModal } from "@/features/wallet/wallet-modal";
import {
  COVER_OUTCOME,
  coverClearsLiquidation,
  realizedVolatility,
  REFUND_ROUTER_ABI,
  STOCK_ISSUER_ABI,
  STOCK_PERP_ABI,
  STOCK_RELAY_ABI,
  STOCK_SIDE,
  STOCK_TOKEN_ABI,
  STOCK_VAULT_ABI,
  STOCK_VAULT_REGISTRY_ABI,
  stockSymbol,
  TEST_USDC_ABI,
  touchCoverPremium,
  touchProbability,
  TOUCH_COVER_ABI,
  type CoverPosition,
  type StockDeployment,
  type WorkspaceFeed,
  type WorkspacePerp,
  type WorkspacePerpContext,
  type WorkspacePerpStats,
} from "@naryx/sdk";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState, type ReactNode } from "react";
import {
  BaseError, ContractFunctionRevertedError, encodeFunctionData, formatUnits, getAddress, hexToString, parseUnits, type Abi, type Address, type Hex,
} from "viem";
import { usePublicClient } from "wagmi";
import { useTerminal } from "../shell/terminal-context";
import { MarketChart } from "./market-chart";
import { PhoenixMarketPanel } from "./phoenix-market-panel";
import { useMarketWorkspace } from "./use-market-workspace";
import styles from "./stock-desk.module.css";

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const AMOUNT = /^(?:0|[1-9]\d{0,9})(?:\.\d{1,6})?$/;
const TOKEN_AMOUNT = /^(?:0|[1-9]\d{0,9})(?:\.\d{1,18})?$/;
const SLIPPAGE_BPS = BigInt(100);
const FAUCET_ATOMS = BigInt(1_000_000_000);
const COVER_LOAD_BPS = 1500;
const HORIZONS = [["1h", 3_600], ["4h", 14_400], ["24h", 86_400]] as const;
const MARGIN_PRESETS = ["25", "50", "100", "250"] as const;
const SPOT_PRESETS = ["50", "100", "250", "500"] as const;
const ZERO = BigInt(0);
const BPS = BigInt(10_000);
const NO_ACCOUNT = "0x0000000000000000000000000000000000000001" as Address;

function deploymentFromEnv(): StockDeployment | null {
  const raw = process.env.NEXT_PUBLIC_NARYX_STOCKS_DEPLOYMENT;
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    const fields = { usdc: "usdc", relay: "priceRelay", issuer: "stockIssuer", perp: "isolatedPerp", cover: "touchCover", router: "refundRouter" } as const;
    const keys = Object.keys(fields) as (keyof typeof fields)[];
    if (keys.some((key) => typeof value[fields[key]] !== "string" || !ADDRESS.test(value[fields[key]] as string))) return null;
    if (value.chainId !== EVM_CHAINS.stocks.id || typeof value.tokens !== "object" || value.tokens === null) return null;
    const tickers = Object.keys(value.tokens).filter((ticker) => /^[A-Z0-9]{1,31}$/.test(ticker)).sort();
    if (tickers.length === 0) return null;
    const addresses = Object.fromEntries(keys.map((key) => [key, getAddress(value[fields[key]] as string)])) as Record<keyof typeof fields, Address>;
    const registry = typeof value.vaultRegistry === "string" && ADDRESS.test(value.vaultRegistry) ? getAddress(value.vaultRegistry) : undefined;
    return { chainId: EVM_CHAINS.stocks.id, tickers, ...addresses, ...(registry ? { vaultRegistry: registry } : {}) };
  } catch {
    return null;
  }
}

const DEPLOYMENT = deploymentFromEnv();

const usd = (atoms: bigint) => atoms > ZERO && atoms < BigInt(10_000) ? "<$0.01"
  : `$${Number(formatUnits(atoms, 6)).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const price = (e8: bigint) => Number(formatUnits(e8, 8)).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 });
const tokens = (atoms: bigint) => Number(formatUnits(atoms, 18)).toLocaleString(undefined, { maximumFractionDigits: 6 });
const compact = (value: number) => `$${Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(value)}`;
const percent = (bps: number) => `${bps > 0 ? "+" : ""}${(bps / 100).toFixed(2)}%`;
const leverageBps = (text: string) => /^[1-9]\d{0,2}(?:\.\d{1,2})?$/.test(text) ? BigInt(Math.round(Number(text) * 100)) * BigInt(100) : ZERO;

type CoverQuoteResponse = {
  quote: { buyer: Address; symbol: Hex; startHour: string; endHour: string; direction: number; levelE8: string; payoutAtoms: string;
    premiumAtoms: string; expiry: string; nonce: string };
  signature: Hex;
};

function onchainQuote(response: CoverQuoteResponse) {
  const q = response.quote;
  return { buyer: getAddress(q.buyer), symbol: q.symbol, startHour: BigInt(q.startHour), endHour: BigInt(q.endHour), direction: q.direction,
    levelE8: BigInt(q.levelE8), payoutAtoms: BigInt(q.payoutAtoms), premiumAtoms: BigInt(q.premiumAtoms), expiry: BigInt(q.expiry), nonce: BigInt(q.nonce) };
}

function explain(cause: unknown, label: string): string {
  if (cause instanceof BaseError) {
    const revert = cause.walk((error) => error instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError) {
      return revert.data?.errorName ? `${label} was refused by the contract (${revert.data.errorName}).` : `${label} was refused by the contract.`;
    }
    return cause.shortMessage;
  }
  return cause instanceof Error ? cause.message.split("\n")[0]! : `${label} failed.`;
}

/** The closest level to liquidation that the contract will accept as covering it. */
function provenLevel(position: CoverPosition, liquidationE8: bigint): bigint | null {
  const step = position.direction === "up" ? BigInt(1) : -BigInt(1);
  for (let offset = ZERO; offset < BigInt(64); offset += BigInt(1)) {
    const level = liquidationE8 + step * offset;
    if (level > ZERO && coverClearsLiquidation(position, level)) return level;
  }
  return null;
}

function liquidationOf(side: "long" | "short", margin: bigint, notional: bigint, markE8: bigint, maintenanceBps: number): bigint | null {
  if (margin <= ZERO || notional <= ZERO || markE8 <= ZERO) return null;
  const buffer = margin - notional * BigInt(maintenanceBps) / BPS;
  const level = side === "long" ? markE8 - markE8 * buffer / notional : markE8 + markE8 * buffer / notional;
  return level > ZERO ? level : null;
}

export function StockDesk() {
  if (!DEPLOYMENT) {
    return <section className={styles.empty} aria-labelledby="stock-desk-title">
      <h2 id="stock-desk-title">Stock desk</h2>
      <p>The stock desk contracts are not deployed on {EVM_CHAINS.stocks.name} yet, so trading is unavailable here.</p>
    </section>;
  }
  return <Desk deployment={DEPLOYMENT} />;
}

type Market = { perp: WorkspacePerp | undefined; stats: WorkspacePerpStats | undefined };

function Desk({ deployment }: { deployment: StockDeployment }) {
  const { publicApiBaseUrl } = useTerminal();
  const [ticker, setTicker] = useState(deployment.tickers[0]!);
  const perps = useMarketWorkspace<WorkspaceFeed<WorkspacePerp>>(publicApiBaseUrl, "/v1/workspace/perps", 120_000);
  const stats = useMarketWorkspace<WorkspaceFeed<WorkspacePerpStats>>(publicApiBaseUrl, "/v1/workspace/perps/stats", 20_000);
  const markets = useMemo(() => new Map(deployment.tickers.map((entry) => [entry, {
    perp: perps.data?.entries.find((row) => row.symbol === entry),
    stats: stats.data?.entries.find((row) => row.symbol === entry),
  } satisfies Market])), [deployment.tickers, perps.data, stats.data]);
  const market = markets.get(ticker)!;
  const watchlist = <aside className={styles.watch} aria-label="Instruments">
    <div className={styles.watchHead}><span>Instrument</span><span>Price</span><span>24h</span></div>
    <div role="listbox" aria-label="Instruments">
      {deployment.tickers.map((entry) => {
        const row = markets.get(entry)!;
        const change = row.stats?.changeBps ?? null;
        return <button key={entry} type="button" role="option" aria-selected={entry === ticker} className={styles.watchRow} onClick={() => setTicker(entry)}>
          <span className={styles.watchName}><InstrumentLogo symbol={entry} url={row.perp?.iconUrl ?? null} size={18} /><span><strong>{entry}</strong><small>{row.perp?.name ?? ""}</small></span></span>
          <span className={styles.num}>{row.stats ? Number(row.stats.markPrice).toLocaleString(undefined, { maximumFractionDigits: 2 }) : "-"}</span>
          <span className={`${styles.num} ${change === null ? styles.flat : change >= 0 ? styles.up : styles.down}`}>{change === null ? "-" : percent(change)}</span>
        </button>;
      })}
    </div>
  </aside>;
  return <section className={styles.desk} aria-labelledby="stock-desk-title">
    <h2 id="stock-desk-title" className={styles.srOnly}>Stock desk</h2>
    <DeskBody key={ticker} deployment={deployment} ticker={ticker} market={market} watchlist={watchlist} />
  </section>;
}

function DeskBody({ deployment, ticker, market, watchlist }: { deployment: StockDeployment; ticker: string; market: Market; watchlist: ReactNode }) {
  const wallet = useEvmWallet();
  const modal = useWalletModal();
  const client = usePublicClient({ chainId: EVM_CHAINS.stocks.id });
  const queryClient = useQueryClient();
  const { publicApiBaseUrl } = useTerminal();
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [tab, setTab] = useState<"perp" | "spot" | "earn">("perp");
  const [book, setBook] = useState<"positions" | "covers">("positions");
  const account = wallet.account && wallet.onChain("stocks") ? wallet.account : null;
  const holder = account ?? NO_ACCOUNT;
  const symbol = stockSymbol(ticker);
  const context = useMarketWorkspace<WorkspacePerpContext>(publicApiBaseUrl, `/v1/workspace/perps/${encodeURIComponent(ticker)}`, 60_000);
  const entries = context.data?.candles?.entries;
  const candles = useMemo(() => entries ?? [], [entries]);
  const volatility = useMemo(() => realizedVolatility(candles.map((bar) => Number(bar.close)), 3_600), [candles]);

  const state = useQuery({
    queryKey: ["stock-desk", deployment.chainId, holder, ticker], enabled: client !== undefined, refetchInterval: 10_000, retry: false,
    queryFn: async () => {
      if (!client) throw new Error("No client");
      const read = <T,>(address: Address, abi: Abi, functionName: string, args: readonly unknown[] = []) =>
        client.readContract({ address, abi, functionName, args }) as Promise<T>;
      const [[markE8, publishTime], usdcBalance, token, perpMarket, spread, block] = await Promise.all([
        read<readonly [bigint, bigint]>(deployment.relay, STOCK_RELAY_ABI, "peek", [symbol]),
        read<bigint>(deployment.usdc, TEST_USDC_ABI, "balanceOf", [holder]),
        read<Address>(deployment.issuer, STOCK_ISSUER_ABI, "tokenOf", [symbol]),
        read<{ config: { maxLeverageBps: number; maintenanceBps: number; takerFeeBps: number; maxPriceAgeSeconds: number; paused: boolean }; listed: boolean }>(
          deployment.perp, STOCK_PERP_ABI, "getMarket", [symbol]),
        read<bigint>(deployment.issuer, STOCK_ISSUER_ABI, "currentSpreadBps", [symbol]),
        client.getBlock(),
      ]);
      const tokenBalance = await read<bigint>(token, STOCK_TOKEN_ABI, "balanceOf", [holder]);
      const count = await read<bigint>(deployment.perp, STOCK_PERP_ABI, "positionCount", [holder]);
      const ids = count === ZERO ? [] : await read<readonly bigint[]>(deployment.perp, STOCK_PERP_ABI, "positionsOf",
        [holder, count > BigInt(20) ? count - BigInt(20) : ZERO, BigInt(20)]);
      const positions = await Promise.all(ids.map(async (id) => {
        const position = await read<{ symbol: Hex; side: number; status: number; margin: bigint; notional: bigint; entryPriceE8: bigint;
          maintenanceBps: number; payout: bigint }>(deployment.perp, STOCK_PERP_ABI, "getPosition", [id]);
        const [peek] = await read<readonly [bigint, bigint]>(deployment.relay, STOCK_RELAY_ABI, "peek", [position.symbol]);
        const open = position.status === 1;
        const [value, liquidation, liquidatable, covers] = await Promise.all([
          open && peek > ZERO ? read<bigint>(deployment.perp, STOCK_PERP_ABI, "payoutAt", [id, peek]) : Promise.resolve(position.payout),
          read<bigint>(deployment.perp, STOCK_PERP_ABI, "liquidationPrice", [id]),
          open && peek > ZERO ? read<boolean>(deployment.perp, STOCK_PERP_ABI, "isLiquidatable", [id, peek]) : Promise.resolve(false),
          read<readonly bigint[]>(deployment.router, REFUND_ROUTER_ABI, "coversOfPosition", [id]),
        ]);
        return { id, ...position, ticker: hexToString(position.symbol, { size: 32 }), value, liquidation, liquidatable, covers };
      }));
      const coverCount = await read<bigint>(deployment.cover, TOUCH_COVER_ABI, "coverCount", [holder]);
      const coverIds = coverCount === ZERO ? [] : await read<readonly bigint[]>(deployment.cover, TOUCH_COVER_ABI, "coversOf",
        [holder, coverCount > BigInt(20) ? coverCount - BigInt(20) : ZERO, BigInt(20)]);
      const grace = await read<number>(deployment.cover, TOUCH_COVER_ABI, "resolutionGraceSeconds");
      const covers = await Promise.all(coverIds.map(async (id) => {
        const cover = await read<{ windowId: Hex; payoutAtoms: bigint; premiumAtoms: bigint; claimed: boolean }>(deployment.cover, TOUCH_COVER_ABI, "getCover", [id]);
        const window = await read<{ symbol: Hex; startHour: bigint; endHour: bigint; direction: number; levelE8: bigint; outcome: number }>(
          deployment.cover, TOUCH_COVER_ABI, "getWindow", [cover.windowId]);
        const claimable = window.outcome === 0 ? ZERO : await read<bigint>(deployment.cover, TOUCH_COVER_ABI, "claimable", [id]);
        return { id, ...cover, window, claimable, ticker: hexToString(window.symbol, { size: 32 }) };
      }));
      return { markE8, publishTime, usdcBalance, token, tokenBalance, market: perpMarket, spread, now: block.timestamp, positions: positions.reverse(),
        covers: covers.reverse(), grace: BigInt(grace) };
    },
  });

  async function send(label: string, to: Address, abi: Abi, functionName: string, args: readonly unknown[]) {
    if (!client || !account) throw new Error("Connect a wallet first.");
    const data = encodeFunctionData({ abi, functionName, args });
    await client.call({ account, to, data });
    setBusy(label);
    const hash = await wallet.sendTransaction("stocks", { to, data, value: "0" });
    if (!await wallet.waitForReceipt("stocks", hash)) throw new Error(`${label} failed on chain.`);
  }

  async function ensureAllowance(token: Address, spender: Address, amount: bigint) {
    if (!client || !account) throw new Error("Connect a wallet first.");
    const current = await client.readContract({ address: token, abi: STOCK_TOKEN_ABI, functionName: "allowance", args: [account, spender] });
    if (current < amount) await send("Approving", token, STOCK_TOKEN_ABI, "approve", [spender, amount]);
  }

  async function run(label: string, action: () => Promise<string>) {
    if (busy) return;
    setMessage(null);
    setBusy(label);
    try {
      setMessage({ text: await action(), ok: true });
    } catch (cause) {
      setMessage({ text: explain(cause, label), ok: false });
    } finally {
      setBusy(null);
      await queryClient.invalidateQueries({ queryKey: ["stock-desk", deployment.chainId] });
    }
  }

  async function fetchQuote(params: Record<string, string>): Promise<CoverQuoteResponse> {
    if (!publicApiBaseUrl) throw new Error("The cover quoter is not configured.");
    const response = await fetch(`${publicApiBaseUrl.replace(/\/$/, "")}/v1/stocks/cover-quote?${new URLSearchParams(params)}`, { cache: "no-store" });
    const body = await response.json().catch(() => null) as (CoverQuoteResponse & { error?: { message?: string } }) | null;
    if (!response.ok || !body?.signature) throw new Error(body?.error?.message ?? "The cover quoter could not price this cover.");
    return body;
  }

  async function protect(position: { id: bigint; side: number; margin: bigint; notional: bigint; entryPriceE8: bigint; maintenanceBps: number;
    liquidation: bigint; ticker: string }) {
    if (!account) throw new Error("Connect a wallet first.");
    const level = provenLevel({ direction: position.side === 0 ? "up" : "down", marginAtoms: position.margin, notionalAtoms: position.notional,
      entryPriceE8: position.entryPriceE8, maintenanceBps: BigInt(position.maintenanceBps) }, position.liquidation);
    if (level === null) throw new Error("No cover level provably covers this liquidation.");
    const signed = await fetchQuote({ buyer: account, ticker: position.ticker, direction: position.side === 0 ? "down" : "up",
      levelE8: level.toString(), payoutAtoms: position.margin.toString(), horizonSeconds: "86400" });
    const quote = onchainQuote(signed);
    await ensureAllowance(deployment.usdc, deployment.router, quote.premiumAtoms);
    await send("Protecting", deployment.router, REFUND_ROUTER_ABI, "protectPosition", [position.id, quote, signed.signature]);
    return `Position ${position.id} is now protected for ${usd(quote.premiumAtoms)}.`;
  }

  const data = state.data;
  const age = data && data.publishTime > ZERO ? Number(data.now - data.publishTime) : null;
  const fresh = data !== undefined && age !== null && age <= data.market.config.maxPriceAgeSeconds;
  const paused = data?.market.config.paused ?? false;
  const change = market.stats?.changeBps ?? null;
  const name = market.perp?.name ?? ticker;

  const gate: { label: string; action?: () => void } | null = !wallet.account ? { label: "Connect wallet", action: () => modal.open("evm") }
    : !wallet.onChain("stocks") ? { label: `Switch to ${EVM_CHAINS.stocks.name}`, action: () => void wallet.switchNetwork("stocks") }
      : !data ? { label: state.error ? "Contracts unreachable" : "Loading" }
        : paused ? { label: "Market paused" }
          : !fresh ? { label: "Waiting for a fresh price" }
            : busy ? { label: `${busy}: confirm in wallet` } : null;

  return <div className={styles.grid}>
    <header className={styles.bar}>
      <details className={styles.instrumentPicker} onKeyDown={(event) => {
        if (event.key !== "Escape" || !event.currentTarget.open) return;
        event.currentTarget.open = false;
        event.currentTarget.querySelector("summary")?.focus();
      }}>
        <summary className={styles.identity} aria-label={`${ticker}, select instrument`}>
          <InstrumentLogo symbol={ticker} url={market.perp?.iconUrl ?? null} size={28} />
          <span><strong className={styles.name}>{ticker} <span>{name}</span></strong>
            <span className={styles.meta}>{ticker}t · {EVM_CHAINS.stocks.name}</span>
          </span>
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" strokeWidth="1.4" /></svg>
        </summary>
        {watchlist}
      </details>
      <dl className={styles.facts}>
        <Fact label="Mark">{data && data.markE8 > ZERO ? price(data.markE8) : "-"}</Fact>
        <Fact label="24h change"><span className={change === null ? styles.flat : change >= 0 ? styles.up : styles.down}>{change === null ? "-" : percent(change)}</span></Fact>
        <Fact label="Price age">{age === null ? "-" : age < 60 ? `${age}s` : `${Math.floor(age / 60)}m`}</Fact>
        <Fact label="Spot spread">{data ? `${(Number(data.spread) / 100).toFixed(2)}%` : "-"}</Fact>
        <Fact label="Max leverage">{data?.market.listed ? `${data.market.config.maxLeverageBps / 10_000}x` : "-"}</Fact>
        <Fact label="24h volume">{market.stats ? compact(Number(market.stats.dayVolumeUsd)) : "-"}</Fact>
        <Fact label="Session">{market.stats?.session.label ?? "-"}</Fact>
      </dl>
    </header>
    <section className={styles.chart} aria-label={`${ticker} price chart`}>
      {data && !fresh ? <p className={styles.alert} role="alert">Trading in {ticker} resumes when the relay posts a fresh price
        ({age === null ? "no price yet" : `last one ${age}s ago, limit ${data.market.config.maxPriceAgeSeconds}s`}).</p> : null}
      {candles.length ? <MarketChart key={ticker} symbol={ticker} title={`${ticker} price reference`} candles={candles} source="Phoenix reference" /> : <p className={styles.muted}>{context.loading ? "Loading price history" : "No price history yet."}</p>}
    </section>
    <div className={styles.marketActivity}><PhoenixMarketPanel key={ticker} book={context.data?.book ?? null} symbol={ticker} reference /></div>
      <section className={styles.bottom} aria-label="Your trades">
        <div className={styles.bookTabs} role="tablist">
          <button type="button" role="tab" aria-selected={book === "positions"} onClick={() => setBook("positions")}>Positions <span>{data?.positions.filter((p) => p.status === 1).length ?? 0}</span></button>
          <button type="button" role="tab" aria-selected={book === "covers"} onClick={() => setBook("covers")}>Refund covers <span>{data?.covers.length ?? 0}</span></button>
        </div>
        {!account || !data ? <p className={styles.muted}>Connect a wallet on {EVM_CHAINS.stocks.name} to see your positions and covers.</p>
          : book === "positions" ? data.positions.length === 0 ? <p className={styles.muted}>No positions yet. Open one from the ticket.</p>
          : <table className={styles.table}>
            <thead><tr><th>Instrument</th><th>Side</th><th className={styles.num}>Margin</th><th className={styles.num}>Entry</th>
              <th className={styles.num}>Liquidation</th><th className={styles.num}>Value</th><th>Protection</th><th aria-label="Actions" /></tr></thead>
            <tbody>{data.positions.map((position) => {
              const open = position.status === 1;
              const leverage = Number(position.notional * BigInt(100) / position.margin) / 100;
              return <tr key={position.id.toString()} data-closed={!open || undefined}>
                <td><span className={styles.cellInstrument}><InstrumentLogo symbol={position.ticker} size={18} />{position.ticker}</span></td>
                <td><span className={position.side === 0 ? styles.longTag : styles.shortTag}>{position.side === 0 ? "Long" : "Short"} {leverage.toFixed(1)}x</span></td>
                <td className={styles.num}>{usd(position.margin)}</td>
                <td className={styles.num}>{price(position.entryPriceE8)}</td>
                <td className={styles.num}>{price(position.liquidation)}</td>
                <td className={`${styles.num} ${position.value >= position.margin ? styles.up : styles.down}`}>{usd(position.value)}</td>
                <td>{position.covers.length ? <span className={styles.shield}>Refund cover #{position.covers.join(", #")}</span>
                  : open ? <span className={styles.muted}>None</span> : null}</td>
                <td className={styles.actions}>
                  {!open ? <span className={styles.muted}>{position.status === 3 ? "Liquidated" : "Closed"}</span> : null}
                  {open && position.liquidatable ? <button type="button" disabled={busy !== null} onClick={() => void run("Liquidate", async () => {
                    await send("Liquidating", deployment.perp, STOCK_PERP_ABI, "liquidate", [position.id]);
                    return `Position ${position.id} was liquidated. Claim its refund cover once the window settles.`;
                  })}>Liquidate</button> : null}
                  {open && !position.liquidatable && position.covers.length === 0 ? <button type="button" disabled={busy !== null || !fresh}
                    onClick={() => void run("Protect", () => protect(position))}>Protect</button> : null}
                  {open ? <button type="button" disabled={busy !== null} onClick={() => void run("Close", async () => {
                    await send("Closing", deployment.perp, STOCK_PERP_ABI, "close", [position.id]);
                    return `Closed position ${position.id}.`;
                  })}>Close</button> : null}
                </td>
              </tr>;
            })}</tbody>
          </table>
          : data.covers.length === 0 ? <p className={styles.muted}>No refund covers yet. Turn on protection when you open a position.</p>
            : <table className={styles.table}>
              <thead><tr><th>Instrument</th><th>Pays if price</th><th>Window, UTC</th><th className={styles.num}>Pays</th><th className={styles.num}>Cost</th><th>Outcome</th><th aria-label="Actions" /></tr></thead>
              <tbody>{data.covers.map((cover) => {
                const resolvable = cover.window.outcome === 0 && data.now >= cover.window.endHour + data.grace;
                return <tr key={cover.id.toString()}>
                  <td><span className={styles.cellInstrument}><InstrumentLogo symbol={cover.ticker} size={18} />{cover.ticker}</span></td>
                  <td>{cover.window.direction === 0 ? "falls to" : "rises to"} {price(cover.window.levelE8)}</td>
                  <td>{new Date(Number(cover.window.startHour) * 1000).toISOString().slice(5, 16).replace("T", " ")} to {new Date(Number(cover.window.endHour) * 1000).toISOString().slice(11, 16)}</td>
                  <td className={styles.num}>{usd(cover.payoutAtoms)}</td><td className={styles.num}>{usd(cover.premiumAtoms)}</td>
                  <td>{cover.claimed ? "Claimed" : COVER_OUTCOME[cover.window.outcome]}</td>
                  <td className={styles.actions}>{resolvable ? <button type="button" disabled={busy !== null} onClick={() => void run("Settle window", async () => {
                    await send("Settling", deployment.cover, TOUCH_COVER_ABI, "resolve", [cover.windowId]);
                    return `Settled the ${cover.ticker} window.`;
                  })}>Settle</button> : !cover.claimed && cover.window.outcome !== 0 ? <button type="button" disabled={busy !== null} onClick={() => void run("Claim", async () => {
                    await send("Claiming", deployment.cover, TOUCH_COVER_ABI, "claim", [cover.id]);
                    return cover.claimable > ZERO ? `Claimed ${usd(cover.claimable)}.` : "Settled with nothing to pay.";
                  })}>{cover.claimable > ZERO ? `Claim ${usd(cover.claimable)}` : "Close out"}</button> : null}</td>
                </tr>;
              })}</tbody>
            </table>}
      </section>
    <aside className={styles.ticket} aria-label={`Trade ${ticker}`}>
      <div className={styles.ticketHead}>
        <div className={styles.tabs} role="tablist" aria-label="Ticket">
          {([["perp", "Perpetual"], ["spot", "Stock"], ["earn", "Earn"]] as const).map(([key, label]) =>
            <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)}>{label}</button>)}
        </div>
        {account && data ? <div className={styles.wallet}>
          <span>{usd(data.usdcBalance)} <small>test USDC</small></span>
          <button type="button" className={styles.link} disabled={busy !== null} onClick={() => void run("Faucet", async () => {
            await send("Minting test USDC", deployment.usdc, TEST_USDC_ABI, "mint", [account, FAUCET_ATOMS]);
            return `Added ${usd(FAUCET_ATOMS)} test USDC to your wallet.`;
          })}>Add $1,000</button>
        </div> : null}
      </div>

      {tab === "perp" ? <PerpTicket ticker={ticker} data={account ? data : undefined} mark={data} volatility={volatility} gate={gate}
        onOpen={(side, margin, lev, refund, horizon) => void run("Open position", async () => {
          if (!client || !account || !data) throw new Error("Connect a wallet first.");
          const fee = await client.readContract({ address: deployment.perp, abi: STOCK_PERP_ABI, functionName: "openFee", args: [symbol, margin, lev] });
          if (!refund) {
            await ensureAllowance(deployment.usdc, deployment.perp, margin + fee);
            await send("Opening", deployment.perp, STOCK_PERP_ABI, "open", [symbol, STOCK_SIDE[side], margin, lev, account, account]);
            return `Opened a ${side} ${ticker} position with ${usd(margin)} margin.`;
          }
          const notional = margin * lev / BPS;
          const liquidation = await client.readContract({ address: deployment.perp, abi: STOCK_PERP_ABI, functionName: "liquidationPriceAt",
            args: [margin, notional, data.markE8, BigInt(data.market.config.maintenanceBps), STOCK_SIDE[side]] });
          const level = provenLevel({ direction: side === "long" ? "up" : "down", marginAtoms: margin, notionalAtoms: notional,
            entryPriceE8: data.markE8, maintenanceBps: BigInt(data.market.config.maintenanceBps) }, liquidation);
          if (level === null) throw new Error("No cover level provably covers this liquidation.");
          const signed = await fetchQuote({ buyer: account, ticker, direction: side === "long" ? "down" : "up", levelE8: level.toString(),
            payoutAtoms: margin.toString(), horizonSeconds: String(horizon) });
          const quote = onchainQuote(signed);
          const maxLoss = margin + fee + quote.premiumAtoms;
          await ensureAllowance(deployment.usdc, deployment.router, maxLoss);
          await send("Opening with refund cover", deployment.router, REFUND_ROUTER_ABI, "openRefunded",
            [symbol, STOCK_SIDE[side], margin, lev, quote, signed.signature, maxLoss]);
          return `Opened ${side} ${ticker}. If it touches ${price(level)} you get ${usd(margin)} back. Cover cost ${usd(quote.premiumAtoms)}.`;
        })} /> : null}

      {tab === "spot" ? <SpotTicket ticker={ticker} data={account ? data : undefined} mark={data} gate={gate} onTrade={(side, amount) => void run(side === "buy" ? "Buy" : "Sell", async () => {
        if (!client || !account || !data) throw new Error("Connect a wallet first.");
        if (side === "buy") {
          const [out] = await client.readContract({ address: deployment.issuer, abi: STOCK_ISSUER_ABI, functionName: "quoteBuy", args: [symbol, amount] });
          await ensureAllowance(deployment.usdc, deployment.issuer, amount);
          await send("Buying", deployment.issuer, STOCK_ISSUER_ABI, "buy", [symbol, amount, out * (BPS - SLIPPAGE_BPS) / BPS, account]);
          return `Bought ${tokens(out)} ${ticker}t for ${usd(amount)}.`;
        }
        const [out] = await client.readContract({ address: deployment.issuer, abi: STOCK_ISSUER_ABI, functionName: "quoteSell", args: [symbol, amount] });
        await ensureAllowance(data.token, deployment.issuer, amount);
        await send("Selling", deployment.issuer, STOCK_ISSUER_ABI, "sell", [symbol, amount, out * (BPS - SLIPPAGE_BPS) / BPS, account]);
        return `Sold ${tokens(amount)} ${ticker}t for ${usd(out)}.`;
      })} /> : null}

      {tab === "earn" ? deployment.vaultRegistry ? <EarnTicket registry={deployment.vaultRegistry} account={account} ticker={ticker} data={data} gate={gate}
        busy={busy !== null} run={run} send={send} ensureAllowance={ensureAllowance} /> : <p className={styles.muted}>Earn vaults are not deployed here.</p> : null}

      {message ? <p className={message.ok ? styles.toastOk : styles.toastError} role="status">{message.text}</p> : null}
      {wallet.error ? <p className={styles.toastError}>{wallet.error}</p> : null}
      <p className={styles.fine}>Test network only. Tokenized stocks are backed by USDC at the relay price and are not offered to US persons.</p>
    </aside>
  </div>;
}

type DeskData = {
  markE8: bigint; usdcBalance: bigint; token: Address; tokenBalance: bigint; spread: bigint;
  market: { config: { maxLeverageBps: number; maintenanceBps: number; takerFeeBps: number }; listed: boolean };
};
type Gate = { label: string; action?: () => void } | null;

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return <div><dt>{label}</dt><dd>{children}</dd></div>;
}

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return <div className={styles.row}><span>{label}{hint ? <small>{hint}</small> : null}</span><strong>{children}</strong></div>;
}

function Submit({ gate, disabled, children, onClick }: { gate: Gate; disabled: boolean; children: ReactNode; onClick: () => void }) {
  if (gate) return <button type="button" className={styles.submit} disabled={!gate.action} onClick={gate.action}>{gate.label}</button>;
  return <button type="button" className={styles.submit} disabled={disabled} onClick={onClick}>{children}</button>;
}

function Amount({ label, value, onChange, presets, suffix, error }: {
  label: string; value: string; onChange: (value: string) => void; presets: readonly string[]; suffix: string; error?: string | null;
}) {
  return <div className={styles.amount}>
    <label>
      <span>{label}</span>
      <span className={styles.amountField} data-error={error ? true : undefined}>
        <input value={value} inputMode="decimal" maxLength={24} onChange={(event) => onChange(event.target.value.trim())} />
        <em>{suffix}</em>
      </span>
    </label>
    <div className={styles.presets}>{presets.map((preset) =>
      <button key={preset} type="button" aria-pressed={value === preset} onClick={() => onChange(preset)}>{suffix === "USDC" ? `$${preset}` : preset}</button>)}</div>
    {error ? <p className={styles.fieldError}>{error}</p> : null}
  </div>;
}

function PerpTicket({ ticker, data, mark, volatility, gate, onOpen }: {
  ticker: string; data: DeskData | undefined; mark: DeskData | undefined; volatility: number | null; gate: Gate;
  onOpen: (side: "long" | "short", margin: bigint, leverageBps: bigint, refund: boolean, horizon: number) => void;
}) {
  const [side, setSide] = useState<"long" | "short">("long");
  const [margin, setMargin] = useState("100");
  const [leverage, setLeverage] = useState("5");
  const [refund, setRefund] = useState(true);
  const [horizon, setHorizon] = useState<number>(86_400);
  const maxLeverage = mark ? mark.market.config.maxLeverageBps / 10_000 : 10;
  const lev = leverageBps(leverage);
  const marginAtoms = AMOUNT.test(margin) ? parseUnits(margin, 6) : ZERO;
  const notional = marginAtoms * lev / BPS;
  const markE8 = mark?.markE8 ?? ZERO;
  const maintenance = mark?.market.config.maintenanceBps ?? 0;
  const liquidation = liquidationOf(side, marginAtoms, notional, markE8, maintenance);
  const fee = notional * BigInt(mark?.market.config.takerFeeBps ?? 0) / BPS;
  const premium = useMemo(() => {
    if (!refund || liquidation === null || !volatility || markE8 <= ZERO || marginAtoms <= BigInt(1)) return null;
    const probability = touchProbability({ spot: Number(markE8) / 1e8, level: Number(liquidation) / 1e8, volatility, horizonSeconds: horizon });
    return probability === null ? null : { probability, atoms: touchCoverPremium(probability, marginAtoms, COVER_LOAD_BPS) };
  }, [refund, liquidation, volatility, markE8, marginAtoms, horizon]);
  const leverageError = lev === ZERO || lev < BPS ? "Leverage starts at 1x." : lev > BigInt(Math.round(maxLeverage * 10_000)) ? `Up to ${maxLeverage}x on ${ticker}.` : null;
  const marginError = !AMOUNT.test(margin) || marginAtoms === ZERO ? "Enter an amount." : data && marginAtoms > data.usdcBalance ? `You have ${usd(data.usdcBalance)}.` : null;
  const uncovered = refund ? premium?.atoms ?? null : marginAtoms;
  const loss = liquidation !== null && uncovered !== null ? fee + uncovered : null;
  const move = liquidation !== null && markE8 > ZERO ? Number((liquidation - markE8) * BigInt(10_000) / markE8) / 100 : null;
  return <div className={styles.form}>
    <div className={styles.sides} role="group" aria-label="Direction">
      <button type="button" aria-pressed={side === "long"} data-side="long" onClick={() => setSide("long")}>Long<small>{ticker} goes up</small></button>
      <button type="button" aria-pressed={side === "short"} data-side="short" onClick={() => setSide("short")}>Short<small>{ticker} goes down</small></button>
    </div>
    <Amount label="Margin" value={margin} onChange={setMargin} presets={MARGIN_PRESETS} suffix="USDC" error={margin && marginError !== "Enter an amount." ? marginError : null} />
    <div className={styles.amount}>
      <label><span>Leverage</span>
        <span className={styles.amountField} data-error={leverageError ? true : undefined}>
          <input value={leverage} inputMode="decimal" maxLength={6} onChange={(event) => setLeverage(event.target.value.trim())} /><em>x</em>
        </span>
      </label>
      <div className={styles.presets}>{[2, 5, Math.min(10, maxLeverage), maxLeverage].filter((v, i, all) => all.indexOf(v) === i).map((value) =>
        <button key={value} type="button" aria-pressed={leverage === String(value)} onClick={() => setLeverage(String(value))}>{value}x</button>)}</div>
      {leverageError ? <p className={styles.fieldError}>{leverageError}</p> : null}
    </div>
    <div className={styles.protect} data-on={refund || undefined}>
      <label className={styles.toggle}>
        <input type="checkbox" checked={refund} onChange={(event) => setRefund(event.target.checked)} />
        <span><strong>Refund if liquidated</strong><small>Get your margin back if {ticker} reaches your liquidation price inside the window.</small></span>
      </label>
      {refund ? <div className={styles.horizons} role="group" aria-label="Cover window">
        {HORIZONS.map(([label, seconds]) => <button key={label} type="button" aria-pressed={horizon === seconds} onClick={() => setHorizon(seconds)}>{label}</button>)}
      </div> : null}
    </div>
    <Submit gate={gate} disabled={marginError !== null || leverageError !== null} onClick={() => onOpen(side, marginAtoms, lev, refund, horizon)}>
      {side === "long" ? "Open long" : "Open short"} {ticker}{refund ? " with refund" : ""}
    </Submit>
    <div className={styles.summary}>
      <Row label="Position size">{notional > ZERO ? usd(notional) : "-"}</Row>
      <Row label="Liquidation price" hint={move !== null ? `${move > 0 ? "+" : ""}${move.toFixed(2)}% from now` : undefined}>{liquidation !== null ? `$${price(liquidation)}` : "-"}</Row>
      <Row label="Open fee">{fee > ZERO ? usd(fee) : "-"}</Row>
      {refund ? <Row label="Refund cover" hint={premium ? premium.probability < 0.0001 ? "Under 0.01% chance it pays" : `${(premium.probability * 100).toFixed(premium.probability < 0.01 ? 2 : 1)}% chance it pays` : "Priced when you open"}>
        {premium?.atoms != null ? `about ${usd(premium.atoms)}` : "-"}</Row> : null}
      <Row label={refund ? "Lose if liquidated" : "Most you can lose"}>
        {marginAtoms > ZERO ? refund ? usd(fee + (premium?.atoms ?? ZERO)) : usd(marginAtoms + fee) : "-"}</Row>
    </div>
  </div>;
}

function SpotTicket({ ticker, data, mark: market, gate, onTrade }: { ticker: string; data: DeskData | undefined; mark: DeskData | undefined; gate: Gate; onTrade: (side: "buy" | "sell", amount: bigint) => void }) {
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [amount, setAmount] = useState("100");
  const buying = side === "buy";
  const valid = buying ? AMOUNT.test(amount) : TOKEN_AMOUNT.test(amount);
  const atoms = valid ? parseUnits(amount, buying ? 6 : 18) : ZERO;
  const available = buying ? data?.usdcBalance ?? ZERO : data?.tokenBalance ?? ZERO;
  const spread = market?.spread ?? ZERO;
  const mark = market?.markE8 ?? ZERO;
  const receive = mark === ZERO || atoms === ZERO ? null : buying
    ? atoms * BigInt(10) ** BigInt(20) / mark * (BPS - spread) / BPS
    : atoms * mark / BigInt(10) ** BigInt(20) * (BPS - spread) / BPS;
  const error = !valid || atoms === ZERO ? null : data && atoms > available ? `You have ${buying ? usd(available) : `${tokens(available)} ${ticker}t`}.` : null;
  return <div className={styles.form}>
    <div className={styles.sides} role="group" aria-label="Buy or sell">
      <button type="button" aria-pressed={buying} data-side="long" onClick={() => { setSide("buy"); setAmount("100"); }}>Buy<small>Pay USDC</small></button>
      <button type="button" aria-pressed={!buying} data-side="short" onClick={() => { setSide("sell"); setAmount(data && data.tokenBalance > ZERO ? formatUnits(data.tokenBalance, 18) : "0"); }}>Sell<small>Get USDC</small></button>
    </div>
    <Amount label={buying ? "You pay" : "You sell"} value={amount} onChange={setAmount} presets={buying ? SPOT_PRESETS : []} suffix={buying ? "USDC" : `${ticker}t`} error={error} />
    <div className={styles.summary}>
      <Row label="You receive">{receive === null ? "-" : buying ? `${tokens(receive)} ${ticker}t` : usd(receive)}</Row>
      <Row label="Price">{mark > ZERO ? `$${price(mark)}` : "-"}</Row>
      <Row label="Spread" hint="Wider outside market hours">{market ? `${(Number(spread) / 100).toFixed(2)}%` : "-"}</Row>
      <Row label="You hold">{data ? `${tokens(data.tokenBalance)} ${ticker}t` : "-"}</Row>
    </div>
    <Submit gate={gate} disabled={atoms === ZERO || error !== null} onClick={() => onTrade(side, atoms)}>{buying ? "Buy" : "Sell"} {ticker}t</Submit>
  </div>;
}

type Send = (label: string, to: Address, abi: Abi, functionName: string, args: readonly unknown[]) => Promise<void>;

type VaultLoan = { loanId: bigint; borrower: Address; positionId: bigint; pledgedShares: bigint; principal: bigint; open: boolean };

function EarnTicket({ registry, account, ticker, data, gate, busy, run, send, ensureAllowance }: {
  registry: Address; account: Address | null; ticker: string; data: DeskData | undefined; gate: Gate; busy: boolean;
  run: (label: string, action: () => Promise<string>) => Promise<void>; send: Send;
  ensureAllowance: (token: Address, spender: Address, amount: bigint) => Promise<void>;
}) {
  const client = usePublicClient({ chainId: EVM_CHAINS.stocks.id });
  const [mode, setMode] = useState<"deposit" | "withdraw" | "borrow">("deposit");
  const [amount, setAmount] = useState("1");
  const [share, setShare] = useState("100");
  const [side, setSide] = useState<"long" | "short">("long");
  const [leverage, setLeverage] = useState("2");
  const holder = account ?? NO_ACCOUNT;
  const symbol = stockSymbol(ticker);
  const vault = useQuery({
    queryKey: ["stock-desk", EVM_CHAINS.stocks.id, holder, "earn", ticker], enabled: client !== undefined, refetchInterval: 15_000, retry: false,
    queryFn: async () => {
      if (!client) throw new Error("No client");
      const address = await client.readContract({ address: registry, abi: STOCK_VAULT_REGISTRY_ABI, functionName: "vaultOf", args: [symbol] });
      if (/^0x0{40}$/i.test(address)) return null;
      const read = <T,>(functionName: string, args: readonly unknown[] = []) =>
        client.readContract({ address, abi: STOCK_VAULT_ABI, functionName, args } as never) as Promise<T>;
      const [nav, shares, pledged, claim, ltv] = await Promise.all([
        read<{ tokenValue: bigint; buffer: bigint; locked: bigint; hedgeValue: bigint; loans: bigint; total: bigint }>("navBreakdown"),
        read<bigint>("sharesOf", [holder]), read<bigint>("pledgedOf", [holder]), read<bigint>("claimOf", [holder]), read<bigint>("ltvBps"),
      ]);
      const loans: VaultLoan[] = [];
      if (account && pledged > ZERO) {
        let remaining = pledged;
        let lastId = await read<bigint>("nextLoanId") - BigInt(1);
        while (lastId > ZERO && remaining > ZERO && loans.length < 10) {
          const size = Number(lastId < BigInt(12) ? lastId : BigInt(12));
          const batch = await Promise.all(Array.from({ length: size }, async (_, index) => {
            const loanId = lastId - BigInt(index);
            return { loanId, ...await read<Omit<VaultLoan, "loanId">>("getLoan", [loanId]) };
          }));
          for (const loan of batch) {
            if (loan.open && loan.borrower.toLowerCase() === account.toLowerCase()) {
              loans.push(loan);
              remaining -= loan.pledgedShares;
            }
          }
          lastId -= BigInt(size);
        }
      }
      return { address, nav, shares, pledged, claim, ltv, loans: loans.slice(0, 10) };
    },
  });
  const v = vault.data;
  if (vault.isLoading) return <p className={styles.muted}>Loading the {ticker} vault</p>;
  if (vault.error) return <p className={styles.muted}>The {ticker} vault can be valued again once the relay posts a fresh price.</p>;
  if (!v) return <p className={styles.muted}>There is no earn vault for {ticker} yet.</p>;
  const free = v.shares - v.pledged;
  const sharesOf = (text: string) => /^(?:100|[1-9]?\d)(?:\.\d{1,2})?$/.test(text) ? free * BigInt(Math.round(Number(text) * 100)) / BPS : ZERO;
  const depositAtoms = TOKEN_AMOUNT.test(amount) ? parseUnits(amount, 18) : ZERO;
  const held = data?.tokenBalance ?? ZERO;
  const lev = leverageBps(leverage);
  const claimFree = v.shares === ZERO ? ZERO : v.claim * free / v.shares;
  return <div className={styles.form}>
    <div className={styles.vault}>
      <div><span>Vault value</span><strong>{usd(v.nav.total)}</strong></div>
      <div><span>Your share</span><strong>{usd(v.claim)}</strong></div>
    </div>
    <p className={styles.explain}>Deposit {ticker}t. The vault hedges its price on a perpetual and earns funding plus the refund cover premiums traders pay.</p>
    <div className={styles.horizons} role="tablist" aria-label="Earn action">
      {([["deposit", "Deposit"], ["withdraw", "Withdraw"], ["borrow", "Trade from Earn"]] as const).map(([key, label]) =>
        <button key={key} type="button" aria-pressed={mode === key} onClick={() => setMode(key)}>{label}</button>)}
    </div>
    {mode === "deposit" ? <>
      <Amount label="Deposit" value={amount} onChange={setAmount} presets={[]} suffix={`${ticker}t`}
        error={depositAtoms > held && data ? `You hold ${tokens(held)} ${ticker}t. Buy some on the Stock tab.` : null} />
      <Submit gate={gate} disabled={busy || depositAtoms === ZERO || depositAtoms > held} onClick={() => void run("Deposit", async () => {
        if (!data) throw new Error("Connect a wallet first.");
        await ensureAllowance(data.token, v.address, depositAtoms);
        await send("Depositing", v.address, STOCK_VAULT_ABI, "deposit", [depositAtoms, BigInt(1)]);
        return `Deposited ${amount} ${ticker}t into the vault.`;
      })}>Deposit {ticker}t</Submit>
    </> : null}
    {mode === "withdraw" ? <>
      <Amount label="Withdraw share" value={share} onChange={setShare} presets={["25", "50", "100"]} suffix="%" />
      <div className={styles.summary}><Row label="You receive about">{usd(claimFree * sharesOf(share) / (free === ZERO ? BigInt(1) : free))}</Row></div>
      <Submit gate={gate} disabled={busy || sharesOf(share) === ZERO} onClick={() => void run("Withdraw", async () => {
        const shares = sharesOf(share);
        const value = v.shares === ZERO ? ZERO : v.claim * shares / v.shares;
        await send("Withdrawing", v.address, STOCK_VAULT_ABI, "withdraw", [shares, value * (BPS - SLIPPAGE_BPS) / BPS]);
        return `Withdrew ${share}% of your free vault shares.`;
      })}>Withdraw</Submit>
    </> : null}
    {mode === "borrow" ? <>
      <div className={styles.sides} role="group" aria-label="Direction">
        <button type="button" aria-pressed={side === "long"} data-side="long" onClick={() => setSide("long")}>Long</button>
        <button type="button" aria-pressed={side === "short"} data-side="short" onClick={() => setSide("short")}>Short</button>
      </div>
      <Amount label="Pledge share" value={share} onChange={setShare} presets={["25", "50", "100"]} suffix="%" />
      <Amount label="Leverage" value={leverage} onChange={setLeverage} presets={["1", "2", "3"]} suffix="x" />
      <div className={styles.summary}>
        <Row label="Margin borrowed" hint={`Up to ${Number(v.ltv) / 100}% of pledged value`}>{usd(claimFree * sharesOf(share) / (free === ZERO ? BigInt(1) : free) * v.ltv / BPS)}</Row>
      </div>
      <Submit gate={gate} disabled={busy || sharesOf(share) === ZERO || lev < BPS} onClick={() => void run("Trade from Earn", async () => {
        await send("Opening from Earn", v.address, STOCK_VAULT_ABI, "marginOpen", [sharesOf(share), STOCK_SIDE[side], lev]);
        return `Opened a ${side} ${ticker} position on margin borrowed against your vault shares. Your deposit keeps earning.`;
      })}>Open {side} from Earn</Submit>
    </> : null}
    {v.loans.length ? <div className={styles.loans}>
      {v.loans.map((loan) => <div key={loan.loanId.toString()} className={styles.loan}>
        <span>Loan {loan.loanId.toString()} <small>{usd(loan.principal)} into position {loan.positionId.toString()}</small></span>
        <span className={styles.actions}>
          <button type="button" disabled={busy} onClick={() => void run("Close loan", async () => {
            await send("Closing", v.address, STOCK_VAULT_ABI, "marginClose", [loan.loanId]);
            return `Closed loan ${loan.loanId}. Any profit beyond the loan went to your wallet.`;
          })}>Close</button>
          <button type="button" disabled={busy} onClick={() => void run("Settle loan", async () => {
            await send("Settling", v.address, STOCK_VAULT_ABI, "marginSettle", [loan.loanId]);
            return `Settled loan ${loan.loanId}.`;
          })}>Settle</button>
        </span>
      </div>)}
    </div> : null}
  </div>;
}
