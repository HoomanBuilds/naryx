"use client";

import type { WorkspaceEquity, WorkspaceEquityQuote, WorkspaceFeed } from "@naryx/sdk";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { createPublicClient, formatUnits, http, parseAbi, type Address } from "viem";
import { base } from "viem/chains";
import { useEvmWallet } from "@/features/wallet/evm-wallet";
import { InstrumentLogo } from "@/features/brand/instrument-logo";
import { useMarketWorkspace } from "./use-market-workspace";
import styles from "./market-workspace.module.css";
import sheet from "./equity-catalogue.module.css";

const PAGE_SIZE = 24;
type SortKey = "symbol" | "underlying" | "type" | "session" | "nav" | "chains";
const ISSUER_LABEL = { xStocks: "xStocks", Ondo: "Ondo Global Markets", Base: "Coinbase B20 on Base" } as const;

function sessionOf(asset: WorkspaceEquity): { label: string; tone: "open" | "extended" | "closed" | "halted" } | null {
  if (asset.issuerHalted) return { label: "Halted", tone: "halted" };
  const session = asset.issuerSession?.trim();
  if (!session) return null;
  const key = session.toLowerCase();
  const tone = /pre|post|after|extended|overnight/.test(key) ? "extended" : /open|regular|trading|active/.test(key) ? "open" : "closed";
  return { label: session.charAt(0).toUpperCase() + session.slice(1).replace(/[_-]+/g, " "), tone };
}

function sortValue(asset: WorkspaceEquity, key: SortKey): string | number | null {
  if (key === "symbol") return asset.symbol;
  if (key === "underlying") return asset.underlyingSymbol;
  if (key === "type") return asset.classification;
  if (key === "session") return sessionOf(asset)?.label ?? null;
  if (key === "nav") { const value = Number(asset.navPrice); return asset.navPrice && Number.isFinite(value) ? value : null; }
  return asset.deployments.length;
}

function displayName(name: string) {
  return name.replace(/\s+xStock$/i, "");
}

function decimalFormat(value: string, digits: number, minimum = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number.toLocaleString(undefined, { minimumFractionDigits: minimum, maximumFractionDigits: number >= 1 ? digits : 6 }) : value;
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
    <div className={styles.panelHead}><h2><InstrumentLogo symbol={asset.underlyingSymbol} url={asset.iconUrl ?? null} size={28} /> {asset.symbol} / {asset.name}</h2><Link href={`/events?symbol=${encodeURIComponent(asset.underlyingSymbol)}`}>Related events</Link></div>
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
  const [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc" } | null>(null);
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

  const sorted = sort === null ? assets : [...assets].sort((a, b) => {
    const left = sortValue(a, sort.key);
    const right = sortValue(b, sort.key);
    if (left === null || right === null) return left === right ? 0 : left === null ? 1 : -1;
    const order = typeof left === "number" && typeof right === "number" ? left - right : String(left).localeCompare(String(right));
    return sort.dir === "asc" ? order : -order;
  });
  const hasNav = assets.some((asset) => asset.navPrice !== undefined && asset.navPrice !== null);
  const hasMultiplier = assets.some((asset) => asset.multiplier !== undefined && asset.multiplier !== null);
  const hasIsin = assets.some((asset) => asset.isin);
  const hasSession = assets.some((asset) => sessionOf(asset) !== null);
  const toggleSort = (key: SortKey) => setSort((current) => current?.key !== key ? { key, dir: key === "chains" || key === "nav" ? "desc" : "asc" }
    : current.dir === "asc" ? { key, dir: "desc" } : current.dir === "desc" && (key === "chains" || key === "nav") ? { key, dir: "asc" } : null);
  const header = (key: SortKey, label: string, numeric = false) => <th className={numeric ? sheet.num : undefined}
    aria-sort={sort?.key === key ? sort.dir === "asc" ? "ascending" : "descending" : "none"}>
    <button type="button" className={sheet.sort} onClick={() => toggleSort(key)}>{label}
      <span className={sheet.caret} data-dir={sort?.key === key ? sort.dir : undefined} aria-hidden="true" /></button>
  </th>;
  const select = (symbol: string) => setSelected((current) => current === symbol ? null : symbol);

  return <section className={sheet.catalogue} aria-labelledby="equities-title">
    <header className={sheet.head}>
      <h2 id="equities-title">Tokenized stocks and ETFs</h2>
      <p>{ISSUER_LABEL[issuer]} issuer catalogue</p>
    </header>
    <div className={sheet.toolbar}>
      <div className={sheet.tools}>
        <label className={sheet.select}><span>Issuer</span><select value={issuer} onChange={(event) => { setIssuer(event.target.value === "Ondo" ? "Ondo" : event.target.value === "Base" ? "Base" : "xStocks"); setLimit(PAGE_SIZE); setSelected(null); }}>
          <option value="xStocks">xStocks</option><option value="Ondo">Ondo</option><option value="Base">Base (Coinbase B20)</option>
        </select></label>
        <label className={sheet.search}><span className={sheet.srOnly}>Search equities</span><input value={input} maxLength={100} onChange={(e) => { setInput(e.target.value); setLimit(PAGE_SIZE); }} placeholder="Company or ticker" /></label>
      </div>
      {data ? <p className={sheet.meta}><span>{assets.length.toLocaleString()} instruments</span><span>Observed {new Date(data.observedAtMs).toLocaleString()}</span></p> : null}
    </div>
    {loading ? <p className={sheet.notice} role="status">Loading the {issuer} catalogue</p> : null}
    {error ? <p className={sheet.notice} role="status">{error}{data ? ". Showing the last available catalogue." : ""}</p> : null}
    {data && assets.length === 0 ? <p className={sheet.notice}>No matching {issuer} instruments.</p> : null}
    {isOndo && ondo.data?.feed === null ? <p className={sheet.notice}>The Ondo catalogue requires issuer data access. <a href="https://ondo.finance/global-markets" target="_blank" rel="noreferrer">View Ondo Global Markets</a></p> : null}
    {(isBase ? baseStocks.data?.complete === false : !isOndo && xstocks.data?.complete === false) ? <p className={sheet.notice}>Showing a partial issuer catalogue.</p> : null}
    {detail ? <div className={sheet.detail}>{isOndo ? <div className={styles.equityDetail}>
      <div className={styles.panelHead}><h3><InstrumentLogo key={detail.symbol} symbol={detail.underlyingSymbol} url={detail.iconUrl ?? null} size={28} /> {detail.symbol} / {detail.name}</h3><Link href={`/events?symbol=${encodeURIComponent(detail.underlyingSymbol)}`}>Related events</Link></div>
      <EquityLiveContext asset={detail} source={ondo.data?.feed?.source ?? null} observedAtMs={ondo.data?.feed?.observedAtMs ?? null} />
      <details className={styles.rules}><summary>Issuer-listed token addresses</summary>
        {detail.deployments.length ? <ul>{detail.deployments.map((deployment) => <li key={`${deployment.network}:${deployment.address}`}>{deployment.network} / <code>{deployment.address}</code></li>)}</ul>
          : <p>No addresses published.</p>}
      </details>
      <p className={styles.caption}>Issuer catalogue data. A qualified trading route is unavailable.</p>
    </div> : isBase ? <div className={styles.equityDetail}>
      <div className={styles.panelHead}><h3><InstrumentLogo key={detail.symbol} symbol={detail.underlyingSymbol} url={detail.iconUrl ?? null} size={28} /> {detail.symbol} / {detail.name}</h3><Link href={`/events?symbol=${encodeURIComponent(detail.underlyingSymbol)}`}>Related events</Link></div>
      <EquityLiveContext asset={detail} source={baseStocks.data?.source ?? null} observedAtMs={baseStocks.data?.observedAtMs ?? null} />
      <BaseStockPosition asset={detail} />
      <details className={styles.rules}><summary>B20 token contract</summary>
        {detail.deployments.length ? <ul>{detail.deployments.map((deployment) => <li key={`${deployment.network}:${deployment.address}`}>{deployment.network} / <code>{deployment.address}</code></li>)}</ul>
          : <p>No address published.</p>}
      </details>
      {detail.description ? <p className={styles.caption}>{detail.description}</p> : null}
      <p className={styles.caption}>Coinbase Tokenized Stocks API reference data for Base. NAV is a reference value, not an execution price, and this listing does not by itself provide a trading route.</p>
    </div> : <EquityQuote key={detail.symbol} asset={detail} baseUrl={baseUrl} source={xstocks.data?.source ?? null} observedAtMs={xstocks.data?.observedAtMs ?? null} />}</div> : null}
    {sorted.length ? <div className={sheet.tableWrap}><table className={sheet.table}>
      <thead><tr>
        {header("symbol", "Instrument")}
        {header("underlying", "Underlying")}
        {header("type", "Type")}
        {hasSession ? header("session", isOndo || isBase ? "Status" : "Session") : null}
        {hasNav ? header("nav", "NAV reference", true) : null}
        {hasMultiplier ? <th className={sheet.num}>Multiplier</th> : null}
        {hasIsin ? <th>ISIN</th> : null}
        {header("chains", "Chains", true)}
      </tr></thead>
      <tbody>{sorted.slice(0, limit).map((asset) => {
        const status = sessionOf(asset);
        const networks = asset.deployments.map((deployment) => deployment.network);
        return <tr key={asset.symbol} aria-selected={asset.symbol === selected} onClick={() => select(asset.symbol)}>
          <td><button type="button" className={sheet.instrument} aria-pressed={asset.symbol === selected} onClick={(event) => { event.stopPropagation(); select(asset.symbol); }}>
            <InstrumentLogo key={`${asset.symbol}:${asset.iconUrl ?? ""}`} symbol={asset.underlyingSymbol} url={asset.iconUrl ?? null} size={20} />
            <span><strong>{asset.symbol}</strong><small title={asset.name}>{displayName(asset.name)}</small></span>
          </button></td>
          <td className={sheet.mono}>{asset.underlyingSymbol}</td>
          <td className={sheet.dim}>{asset.classification ?? (isBase ? "B20 tokenized stock" : isOndo ? "Issuer metadata" : "Tokenized stock")}</td>
          {hasSession ? <td>{status ? <span className={sheet.session} data-tone={status.tone}>{status.label}</span> : <span className={sheet.faint} title="Issuer session unavailable">-</span>}</td> : null}
          {hasNav ? <td className={sheet.num} title={asset.navPriceUpdatedAtMs ? `${new Date(asset.navPriceUpdatedAtMs).toLocaleString()} / ${navAgeLabel(asset.navPriceUpdatedAtMs)}` : undefined}>
            {asset.navPrice ? decimalFormat(asset.navPrice, 2, 2) : "-"}</td> : null}
          {hasMultiplier ? <td className={sheet.num} title={asset.multiplier ?? undefined}>{asset.multiplier ? decimalFormat(asset.multiplier, 6) : "-"}</td> : null}
          {hasIsin ? <td className={`${sheet.mono} ${sheet.dim}`}>{asset.isin ?? "-"}</td> : null}
          <td className={sheet.num}>{networks.length ? <span className={sheet.chains} title={networks.join(", ")}>
            {networks.length === 1 ? networks[0] : `${networks.length} chains`}</span> : <span className={sheet.faint}>-</span>}</td>
        </tr>;
      })}</tbody>
    </table></div> : null}
    {sorted.length > limit ? <div className={sheet.more}><button type="button" onClick={() => setLimit((previous) => previous + PAGE_SIZE)}>
      Show {Math.min(PAGE_SIZE, sorted.length - limit)} more of {(sorted.length - limit).toLocaleString()}</button></div> : null}
  </section>;
}
