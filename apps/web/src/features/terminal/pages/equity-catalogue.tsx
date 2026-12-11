"use client";

import type { WorkspaceEquity, WorkspaceEquityQuote, WorkspaceFeed } from "@naryx/sdk";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { createPublicClient, formatUnits, http, parseAbi, type Address } from "viem";
import { base } from "viem/chains";
import { useEvmWallet } from "@/features/wallet/evm-wallet";
import { useMarketWorkspace } from "./use-market-workspace";
import styles from "./market-workspace.module.css";

const PAGE_SIZE = 24;
const LOCAL_LOGOS = new Set(["AAPL", "AMD", "AMZN", "ANT", "ARM", "AVGO", "BABA", "CBRS", "COIN", "CRM", "CRWD", "CRWV", "CSCO", "DELL", "GOOGL", "HOOD", "IBM", "INTC", "LLY", "META", "MSFT", "MSTR", "MU", "NBIS", "NET", "NFLX", "NVDA", "ORCL", "PANW", "PLTR", "QCOM", "SHAZ", "SKHY", "SNDK", "SNOW", "SPCX", "TSLA", "TSM"]);

function StockLogo({ asset, small = false }: { asset: WorkspaceEquity; small?: boolean }) {
  const ticker = asset.underlyingSymbol.toUpperCase();
  const sources = [LOCAL_LOGOS.has(ticker) ? `/stock-logos/${ticker}.svg` : null, asset.iconUrl ?? null]
    .filter((source): source is string => source !== null);
  const [failed, setFailed] = useState(0);
  const src = sources[failed];
  if (src === undefined) return null;
  // eslint-disable-next-line @next/next/no-img-element
  return <img className={small ? styles.logoSmall : styles.logo} src={src} alt="" loading="lazy" onError={() => setFailed(failed + 1)} />;
}

function navAgeLabel(updatedAtMs: number) {
  const ageMs = Date.now() - updatedAtMs;
  if (ageMs < 0) return "invalid timestamp";
  if (ageMs <= 30 * 60_000) return `${Math.floor(ageMs / 60_000)} min old`;
  if (ageMs <= 24 * 3_600_000) return `${Math.floor(ageMs / 3_600_000)} h old, verify before relying on it`;
  return `${Math.floor(ageMs / 86_400_000)} d old, stale reference only`;
}

function EquityLiveContext({ asset, source, observedAtMs }: { asset: WorkspaceEquity; source: string | null; observedAtMs: number | null }) {
  const status = asset.issuerHalted === null ? "Unavailable" : asset.issuerHalted ? "Issuer halted" : "Not halted by issuer";
  return <dl className={styles.stats}>
    <div><dt>Underlying</dt><dd>{asset.underlyingSymbol}</dd></div>
    <div><dt>Classification</dt><dd>{asset.classification ?? "Unclassified"}</dd></div>
    <div><dt>Issuer session</dt><dd>{asset.issuerSession ?? "Unavailable"}</dd></div>
    <div><dt>Issuer status</dt><dd>{status}</dd></div>
    <div><dt>Networks</dt><dd>{asset.deployments.map((deployment) => deployment.network).join(", ") || "Unavailable"}</dd></div>
    <div><dt>Catalogue</dt><dd>{source ?? "Unavailable"}{observedAtMs !== null ? ` / ${new Date(observedAtMs).toLocaleString()}` : ""}</dd></div>
    {asset.multiplier !== undefined && asset.multiplier !== null ? <div><dt>UI multiplier</dt><dd>{asset.multiplier}</dd></div> : null}
    {asset.totalSupply !== undefined && asset.totalSupply !== null ? <div><dt>Total supply (token units)</dt><dd>{asset.totalSupply}</dd></div> : null}
    {asset.navPrice !== undefined && asset.navPrice !== null ? <div><dt>NAV reference</dt><dd>{asset.navPrice}{asset.navPriceUpdatedAtMs
      ? ` / ${new Date(asset.navPriceUpdatedAtMs).toLocaleString()} / ${navAgeLabel(asset.navPriceUpdatedAtMs)}`
      : " / no update time"}</dd></div> : null}
    {asset.isin ? <div><dt>ISIN</dt><dd>{asset.isin}</dd></div> : null}
    {asset.adgmIsin ? <div><dt>ADGM ISIN</dt><dd>{asset.adgmIsin}</dd></div> : null}
    {asset.pausedFeatures && asset.pausedFeatures.length > 0 ? <div><dt>Paused features</dt><dd>{asset.pausedFeatures.join(", ")}</dd></div> : null}
  </dl>;
}

const B20_ASSET_ABI = parseAbi([
  "function decimals() view returns (uint8)",
  "function balanceOf(address account) view returns (uint256)",
  "function balanceOfUI(address account) view returns (uint256)",
  "function uiMultiplier() view returns (uint256)",
  "function newUIMultiplier() view returns (uint256)",
  "function effectiveAt() view returns (uint256)",
]);
const baseMainnetReadClient = createPublicClient({ chain: base, transport: http() });

function BaseStockPosition({ asset }: { asset: WorkspaceEquity }) {
  const owner = useEvmWallet().account;
  const contract = asset.deployments.find((deployment) => deployment.network === "Base")?.address as Address | undefined;
  const position = useQuery({ queryKey: ["base-b20-position", contract, owner], enabled: owner !== null && contract !== undefined, retry: false,
    queryFn: async () => {
      if (!owner || !contract) throw new Error("Wallet position unavailable.");
      const [block, decimals, rawBalance, uiBalance, multiplier, pendingMultiplier, effectiveAt] = await Promise.all([
        baseMainnetReadClient.getBlock(),
        baseMainnetReadClient.readContract({ address: contract, abi: B20_ASSET_ABI, functionName: "decimals" }),
        baseMainnetReadClient.readContract({ address: contract, abi: B20_ASSET_ABI, functionName: "balanceOf", args: [owner] }),
        baseMainnetReadClient.readContract({ address: contract, abi: B20_ASSET_ABI, functionName: "balanceOfUI", args: [owner] }),
        baseMainnetReadClient.readContract({ address: contract, abi: B20_ASSET_ABI, functionName: "uiMultiplier" }),
        baseMainnetReadClient.readContract({ address: contract, abi: B20_ASSET_ABI, functionName: "newUIMultiplier" }),
        baseMainnetReadClient.readContract({ address: contract, abi: B20_ASSET_ABI, functionName: "effectiveAt" }),
      ]);
      return { decimals, rawBalance, uiBalance, multiplier, pendingMultiplier: effectiveAt > block.timestamp ? pendingMultiplier : null,
        pendingEffectiveAt: effectiveAt > block.timestamp ? effectiveAt : null };
    } });
  if (!owner) return <p className={styles.caption}>Connect an EVM wallet to read its Base B20 position. Reads are signerless and use Base mainnet.</p>;
  if (position.isError) return <p className={styles.caption}>Base B20 position is unavailable for this wallet and token.</p>;
  if (!position.data) return <p className={styles.caption}>Reading Base B20 position.</p>;
  return <dl className={styles.stats}>
    <div><dt>Raw B20 balance</dt><dd>{formatUnits(position.data.rawBalance, position.data.decimals)} {asset.symbol}</dd></div>
    <div><dt>Share-equivalent balance</dt><dd>{formatUnits(position.data.uiBalance, position.data.decimals)}</dd></div>
    <div><dt>Onchain UI multiplier</dt><dd>{formatUnits(position.data.multiplier, 18)}</dd></div>
    {position.data.pendingMultiplier !== null && position.data.pendingEffectiveAt !== null
      ? <div><dt>Pending UI multiplier</dt><dd>{formatUnits(position.data.pendingMultiplier, 18)} at {new Date(Number(position.data.pendingEffectiveAt) * 1_000).toLocaleString()}</dd></div> : null}
  </dl>;
}

function EquityQuote({ asset, baseUrl, source, observedAtMs }: { asset: WorkspaceEquity; baseUrl: string | null; source: string | null; observedAtMs: number | null }) {
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [size, setSize] = useState("25");
  const [request, setRequest] = useState<string | null>(null);
  const quote = useMarketWorkspace<WorkspaceEquityQuote>(baseUrl, request, 20_000);
  const supported = !asset.issuerHalted && asset.deployments.some((deployment) => deployment.network.toLowerCase() === "solana");
  const valid = /^(?:0|[1-9]\d{0,7})(?:\.\d{1,18})?$/.test(size) && Number(size) > 0;

  return <div className={styles.equityDetail}>
    <div className={styles.panelHead}><h2><StockLogo asset={asset} /> {asset.symbol} / {asset.name}</h2><Link href={`/events?symbol=${encodeURIComponent(asset.underlyingSymbol)}`}>Related events</Link></div>
    <EquityLiveContext asset={asset} source={source} observedAtMs={observedAtMs} />
    <details className={styles.rules}><summary>Issuer-listed token addresses</summary>
      {asset.deployments.length ? <ul>{asset.deployments.map((deployment) => <li key={`${deployment.network}:${deployment.address}`}>{deployment.network} / <code>{deployment.address}</code></li>)}</ul>
        : <p>No addresses published.</p>}
    </details>
    <form className={styles.predictControls} onSubmit={(e) => {
      e.preventDefault();
      if (valid && supported) setRequest(`/v1/workspace/equities/${encodeURIComponent(asset.symbol)}/quote?${new URLSearchParams({ side, size })}`);
    }}>
      <label className={styles.field}>Side <select value={side} onChange={(e) => { setSide(e.target.value === "sell" ? "sell" : "buy"); setRequest(null); }}>
        <option value="buy">Buy</option><option value="sell">Sell</option>
      </select></label>
      <label className={styles.field}>{side === "buy" ? "USDC to spend" : `Raw ${asset.symbol} tokens to sell`} <input value={size} inputMode="decimal" maxLength={27} onChange={(e) => { setSize(e.target.value); setRequest(null); }} /></label>
      <button type="submit" disabled={!valid || !supported || quote.loading}>Get reference quote</button>
    </form>
    {!supported ? <p className={styles.notice}>The issuer has no available Solana listing for this instrument.</p> : null}
    {quote.error ? <p className={styles.notice}>A current route is unavailable for this size.</p> : null}
    {quote.data ? <dl className={styles.stats}>
      <div><dt>Input</dt><dd>{formatUnits(BigInt(quote.data.inputAtoms), side === "buy" ? 6 : quote.data.assetDecimals)} {side === "buy" ? "USDC" : asset.symbol}</dd></div>
      <div><dt>Reference output</dt><dd>{formatUnits(BigInt(quote.data.outputAtoms), side === "buy" ? quote.data.assetDecimals : 6)} {side === "buy" ? asset.symbol : "USDC"}</dd></div>
      <div><dt>Router</dt><dd>{quote.data.router ?? "Jupiter"}</dd></div>
      <div><dt>Observed</dt><dd>{new Date(quote.data.observedAtMs).toLocaleTimeString()}</dd></div>
    </dl> : null}
    <p className={styles.caption}>Read-only venue pricing. Token quantities are shown before the issuer&apos;s corporate-action multiplier.</p>
  </div>;
}

export function EquityCatalogue({ baseUrl }: { baseUrl: string | null }) {
  const params = useSearchParams();
  const requestedIssuer = params.get("issuer");
  const initialIssuer: "xStocks" | "Ondo" | "Base" = requestedIssuer === "Ondo" ? "Ondo" : requestedIssuer === "Base" ? "Base" : "xStocks";
  const [issuer, setIssuer] = useState<"xStocks" | "Ondo" | "Base">(initialIssuer);
  const isOndo = issuer === "Ondo";
  const isBase = issuer === "Base";
  const xstocks = useMarketWorkspace<WorkspaceFeed<WorkspaceEquity> & { complete: boolean }>(baseUrl, !isOndo && !isBase ? "/v1/workspace/equities" : null, 90_000);
  const ondo = useMarketWorkspace<{ feed: WorkspaceFeed<WorkspaceEquity> | null }>(baseUrl, isOndo ? "/v1/workspace/ondo" : null, 120_000);
  const baseStocks = useMarketWorkspace<WorkspaceFeed<WorkspaceEquity> & { complete: boolean }>(baseUrl, isBase ? "/v1/workspace/base-stocks" : null, 120_000);
  const active = isOndo ? ondo : isBase ? baseStocks : xstocks;
  const { loading, error } = active;
  const data = isOndo ? ondo.data?.feed : isBase ? baseStocks.data : xstocks.data;
  const [input, setInput] = useState("");
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [selected, setSelected] = useState<string | null>(() => {
    const symbol = params.get("symbol");
    return symbol !== null && /^[A-Za-z0-9.-]{1,32}$/.test(symbol) ? symbol : null;
  });
  const term = input.trim().toLowerCase();
  const assets = (data?.entries ?? []).filter((asset) => (
    [asset.symbol, asset.name, asset.underlyingSymbol].some((field) => field.toLowerCase().includes(term))
  ));
  const detail = assets.find((asset) => asset.symbol === selected);

  return <section className={styles.panel} aria-labelledby="equities-title">
    <div className={styles.panelHead}><h2 id="equities-title">Tokenized stocks and ETFs</h2><span>{issuer} / Market discovery</span></div>
    <div className={styles.catalogueTools}>
      <label className={styles.field}>Issuer <select value={issuer} onChange={(event) => { setIssuer(event.target.value === "Ondo" ? "Ondo" : event.target.value === "Base" ? "Base" : "xStocks"); setLimit(PAGE_SIZE); setSelected(null); }}>
        <option value="xStocks">xStocks</option><option value="Ondo">Ondo</option><option value="Base">Base (Coinbase B20)</option>
      </select></label>
      <label className={styles.field}>Search equities <input value={input} maxLength={100} onChange={(e) => { setInput(e.target.value); setLimit(PAGE_SIZE); }} placeholder="Company or ticker" /></label>
    </div>
    {loading ? <p className={styles.notice} role="status">Loading the {issuer} catalogue</p> : null}
    {error ? <p className={styles.notice} role="status">{error}{data ? ". Showing the last available catalogue." : ""}</p> : null}
    {data && assets.length === 0 ? <p className={styles.notice}>No matching {issuer} instruments.</p> : null}
    {isOndo && ondo.data?.feed === null ? <p className={styles.notice}>The Ondo catalogue requires issuer data access. <a href="https://ondo.finance/global-markets" target="_blank" rel="noreferrer">View Ondo Global Markets</a></p> : null}
    {data ? <p className={styles.caption}>{assets.length.toLocaleString()} instruments / Observed {new Date(data.observedAtMs).toLocaleString()}</p> : null}
    {(isBase ? baseStocks.data?.complete === false : !isOndo && xstocks.data?.complete === false) ? <p className={styles.caption}>Showing a partial issuer catalogue.</p> : null}
    {detail ? isOndo ? <div className={styles.equityDetail}>
      <div className={styles.panelHead}><h3>{detail.symbol} / {detail.name}</h3><Link href={`/events?symbol=${encodeURIComponent(detail.underlyingSymbol)}`}>Related events</Link></div>
      <EquityLiveContext asset={detail} source={ondo.data?.feed?.source ?? null} observedAtMs={ondo.data?.feed?.observedAtMs ?? null} />
      <details className={styles.rules}><summary>Issuer-listed token addresses</summary>
        {detail.deployments.length ? <ul>{detail.deployments.map((deployment) => <li key={`${deployment.network}:${deployment.address}`}>{deployment.network} / <code>{deployment.address}</code></li>)}</ul>
          : <p>No addresses published.</p>}
      </details>
      <p className={styles.caption}>Issuer catalogue data. A qualified trading route is unavailable.</p>
    </div> : isBase ? <div className={styles.equityDetail}>
      <div className={styles.panelHead}><h3><StockLogo key={detail.symbol} asset={detail} /> {detail.symbol} / {detail.name}</h3><Link href={`/events?symbol=${encodeURIComponent(detail.underlyingSymbol)}`}>Related events</Link></div>
      <EquityLiveContext asset={detail} source={baseStocks.data?.source ?? null} observedAtMs={baseStocks.data?.observedAtMs ?? null} />
      <BaseStockPosition asset={detail} />
      <details className={styles.rules}><summary>B20 token contract</summary>
        {detail.deployments.length ? <ul>{detail.deployments.map((deployment) => <li key={`${deployment.network}:${deployment.address}`}>{deployment.network} / <code>{deployment.address}</code></li>)}</ul>
          : <p>No address published.</p>}
      </details>
      {detail.description ? <p className={styles.caption}>{detail.description}</p> : null}
      <p className={styles.caption}>Coinbase Tokenized Stocks API reference data for Base. NAV is a reference value, not an execution price, and this listing does not by itself provide a trading route.</p>
    </div> : <EquityQuote key={detail.symbol} asset={detail} baseUrl={baseUrl} source={xstocks.data?.source ?? null} observedAtMs={xstocks.data?.observedAtMs ?? null} /> : null}
    <div className={styles.catalogueRows}>{assets.slice(0, limit).map((asset) => (
      <button type="button" key={asset.symbol} aria-pressed={asset.symbol === selected} onClick={() => setSelected(asset.symbol)}>
        <strong><StockLogo key={`${asset.symbol}:${asset.iconUrl ?? ""}`} asset={asset} small /> {asset.symbol} <small>{asset.name}</small></strong>
        <small>{isBase ? asset.classification ?? "B20 tokenized stock" : isOndo ? asset.classification ?? "Issuer metadata" : asset.issuerHalted ? "Issuer halted" : asset.issuerSession ?? "Issuer session unavailable"}</small>
        <small>{asset.deployments.map((deployment) => deployment.network).join(", ") || "Network unavailable"}</small>
      </button>
    ))}</div>
    {assets.length > limit ? <div className={`${styles.actionRow} ${styles.catalogueTools}`}><button type="button" onClick={() => setLimit((previous) => previous + PAGE_SIZE)}>Show more</button></div> : null}
  </section>;
}
