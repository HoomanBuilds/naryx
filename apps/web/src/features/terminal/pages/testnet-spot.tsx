"use client";

import { ARBITRUM_SEPOLIA_SPOT_V1, BASE_SEPOLIA_SPOT_V1, BASE_SPOT_FACTORY_ABI, BASE_SPOT_QUOTER_ABI, BASE_SPOT_ROUTER_ABI,
  testnetSpotAssets, testnetSpotTransaction, type BaseSpotSide, type TestnetSpotMarket, type WorkspacePerpContext } from "@naryx/sdk";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useRef, useState } from "react";
import { decodeEventLog, encodeFunctionData, erc20Abi, formatUnits, keccak256, parseUnits, type Address, type Hex } from "viem";
import { useConfig } from "wagmi";
import { getConnection, getPublicClient } from "wagmi/actions";
import { EVM_CHAINS, type EvmDomain } from "@/features/wallet/evm-config";
import { useEvmWallet } from "@/features/wallet/evm-wallet";
import { useWalletModal } from "@/features/wallet/wallet-modal";
import { AssetIcon } from "@/features/brand/chain-icons";
import { MarketChart } from "./market-chart";
import { PhoenixMarketPanel } from "./phoenix-market-panel";
import { useTerminal } from "../shell/terminal-context";
import { useMarketWorkspace } from "./use-market-workspace";
import spot from "./testnet-spot.module.css";

const MARKETS = { base: BASE_SEPOLIA_SPOT_V1, arbitrum: ARBITRUM_SEPOLIA_SPOT_V1 };
const NETWORKS = { base: "Base Sepolia", arbitrum: "Arbitrum Sepolia" };
const EXPLORERS = { base: "https://sepolia.basescan.org", arbitrum: "https://sepolia.arbiscan.io" };
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
function readClient(config: ReturnType<typeof useConfig>, domain: EvmDomain) {
  return getPublicClient(config, { chainId: EVM_CHAINS[domain].id });
}
type SpotReadClient = NonNullable<ReturnType<typeof readClient>>;

async function verifyVenue(client: SpotReadClient, market: TestnetSpotMarket) {
  if (await client.getChainId() !== market.chainId) throw new Error("Spot swaps require the selected test network.");
  const pairs: { address: Address; codeHash: Hex }[] = [market.base, market.quote, market.factory, market.pool, market.quoter];
  if ("routerCodeHash" in market) pairs.push({ address: market.router, codeHash: market.routerCodeHash });
  const [code, routerFactory, routerWeth, pool] = await Promise.all([
    Promise.all(pairs.map((entry) => client.getCode({ address: entry.address }))),
    client.readContract({ address: market.router, abi: BASE_SPOT_ROUTER_ABI, functionName: "factory" }),
    client.readContract({ address: market.router, abi: BASE_SPOT_ROUTER_ABI, functionName: "WETH9" }),
    client.readContract({ address: market.factory.address, abi: BASE_SPOT_FACTORY_ABI, functionName: "getPool", args: [market.base.address, market.quote.address, market.fee] }),
  ]);
  if (code.some((value, index) => !value || keccak256(value) !== pairs[index]?.codeHash)
    || !same(routerFactory, market.factory.address) || !same(routerWeth, market.base.address) || !same(pool, market.pool.address)) {
    throw new Error("The published test pool or router could not be verified.");
  }
}

function readAccount(client: SpotReadClient, market: TestnetSpotMarket, owner: Address) {
  const balance = (token: Address) => client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [owner] });
  return Promise.all([balance(market.base.address), balance(market.quote.address)]);
}

type Draft = { side: BaseSpotSide; size: string; slippage: string };
type Quote = { side: BaseSpotSide; amountIn: bigint; expectedOut: bigint; minOut: bigint; deadline: bigint; approvalRequired: boolean };
type Submission = { hash: Hex; purpose: "approval" | "swap"; quote: Quote };
type Fill = { spent: bigint; received: bigint; gas: bigint };

function observedSwap(receipt: Awaited<ReturnType<SpotReadClient["getTransactionReceipt"]>>, market: TestnetSpotMarket, owner: Address, quote: Quote): Fill | null {
  const { input, output } = testnetSpotAssets(market, quote.side);
  let spent = BigInt(0);
  let received = BigInt(0);
  for (const log of receipt.logs) {
    if (!same(log.address, input.address) && !same(log.address, output.address)) continue;
    try {
      const { args } = decodeEventLog({ abi: erc20Abi, eventName: "Transfer", data: log.data, topics: log.topics });
      if (same(log.address, input.address) && same(args.from, owner) && same(args.to, market.pool.address)) spent += args.value;
      if (same(log.address, output.address) && same(args.to, owner) && same(args.from, market.pool.address)) received += args.value;
    } catch { continue; }
  }
  return spent > BigInt(0) && spent <= quote.amountIn && received >= quote.minOut
    ? { spent, received, gas: receipt.gasUsed * receipt.effectiveGasPrice } : null;
}

export function TestnetSpot() {
  const owner = useEvmWallet().account;
  const config = useConfig();
  const { publicApiBaseUrl } = useTerminal();
  const [domain, setDomain] = useState<EvmDomain>("base");
  const [draft, setDraft] = useState<Draft>({ side: "buy", size: "25", slippage: "50" });
  const client = readClient(config, domain);
  const market = MARKETS[domain];
  const reference = useMarketWorkspace<WorkspacePerpContext>(publicApiBaseUrl, "/v1/workspace/perps/ETH", 30_000);
  const feed = reference.data?.candles;
  const candles = feed?.entries ?? [];
  const last = candles.at(-1);
  const first = last && candles.find((bar) => bar.startsAtMs === last.closesAtMs - 86_400_000);
  const open = Number(first?.open);
  const close = Number(last?.close);
  const change = open > 0 && Number.isFinite(close) ? (close / open - 1) * 100 : null;
  return <section id="spot" className={spot.grid} aria-labelledby="spot-title">
    <header className={spot.bar}>
      <div className={spot.pair}>
        <AssetIcon symbol="ETH" size={28} />
        <div><h2 id="spot-title" title={market.quote.symbol}>WETH / {domain === "base" ? "USDC" : market.quote.symbol}</h2><span>Testnet spot</span></div>
      </div>
      <dl className={spot.facts}>
        <div><dt>ETH reference close</dt><dd>{Number.isFinite(close) ? close.toLocaleString("en-US", { style: "currency", currency: "USD" }) : "-"}</dd></div>
        <div><dt>Reference 24h change</dt><dd className={change === null ? undefined : change >= 0 ? spot.up : spot.down}>{change === null ? "-" : `${change >= 0 ? "+" : ""}${change.toFixed(2)}%`}</dd></div>
        <div><dt>Pool fee</dt><dd>{market.fee / 10_000}%</dd></div>
        <div><dt>Pool</dt><dd><a href={`${EXPLORERS[domain]}/address/${market.pool.address}`} target="_blank" rel="noreferrer">{market.pool.address.slice(0, 6)}...{market.pool.address.slice(-4)}</a></dd></div>
      </dl>
    </header>
    <section className={spot.chart} aria-label="ETH reference price">
      {candles.length ? <MarketChart symbol="ETH" title="ETH perpetual reference" candles={candles} source={feed?.source} />
        : <p className={spot.empty}>{reference.loading ? "Loading ETH reference price" : "ETH reference price unavailable."}</p>}
    </section>
    <div className={spot.marketActivity}><PhoenixMarketPanel book={reference.data?.book ?? null} symbol="ETH" reference /></div>
    <aside className={spot.ticket} aria-label="Swap">
      <div className={spot.ticketHead}><h3>Swap</h3><span>{NETWORKS[domain]}</span></div>
      <SpotTicket key={`${owner ?? "none"}:${domain}`} client={client} owner={owner ?? null} domain={domain}
        setDomain={setDomain} draft={draft} setDraft={setDraft} />
    </aside>
  </section>;
}

function SpotTicket({ client, owner, domain, setDomain, draft, setDraft }: {
  client: SpotReadClient | undefined;
  owner: Address | null;
  domain: EvmDomain;
  setDomain: (domain: EvmDomain) => void;
  draft: Draft;
  setDraft: (draft: Draft) => void;
}) {
  const wallet = useEvmWallet();
  const modal = useWalletModal();
  const config = useConfig();
  const market = MARKETS[domain];
  const network = NETWORKS[domain];
  const explorer = EXPLORERS[domain];
  const { side, size, slippage } = draft;
  const [quote, setQuote] = useState<Quote | null>(null);
  const [pending, setPending] = useState<Submission | null>(null);
  const [result, setResult] = useState<{ hash: Hex; fill: Fill | null; side: BaseSpotSide } | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const { input, output } = testnetSpotAssets(market, side);
  const snapshot = useQuery({ queryKey: ["spot-balances", domain, owner], enabled: client !== undefined && owner !== null, queryFn: async () => {
    if (!client || !owner || await client.getChainId() !== market.chainId) throw new Error(`Expected ${network}.`);
    return readAccount(client, market, owner);
  }, refetchInterval: 30_000, retry: false });
  const atoms = /^(?:0|[1-9]\d{0,7})(?:\.\d{1,18})?$/.test(size) && (size.split(".")[1]?.length ?? 0) <= input.decimals
    ? parseUnits(size, input.decimals) : BigInt(0);
  const balance = snapshot.data?.[side === "buy" ? 1 : 0];
  const outputBalance = snapshot.data?.[side === "buy" ? 0 : 1];
  const enough = balance !== undefined && atoms <= balance;
  const onNetwork = wallet.onChain(domain);

  async function confirm(submission: Submission) {
    if (!client || !owner) return;
    const confirmation = await wallet.waitForReceiptIdentity(domain, submission.hash);
    if (!confirmation.success) { setPending(null); setStatus(`The transaction reverted on ${network}.`); return; }
    if (submission.purpose === "swap") {
      const hash = confirmation.transactionHash as Hex;
      const receipt = await client.getTransactionReceipt({ hash });
      const fill = observedSwap(receipt, market, owner, submission.quote);
      setResult({ hash, fill, side: submission.quote.side });
      setStatus(fill ? fill.spent < submission.quote.amountIn ? "Spot trade confirmed with a partial input fill." : "Spot trade confirmed."
        : "Transaction confirmed. The expected token transfers could not be reconciled.");
      setQuote(null);
    } else {
      setQuote(null);
      setStatus("Allowance confirmed. Preview a fresh quote before signing the trade.");
    }
    setPending(null);
    await snapshot.refetch();
  }

  async function run(action: "quote" | "swap" | "confirm") {
    if (lock.current || !client || !owner) return;
    lock.current = true;
    setBusy(true);
    setStatus(null);
    try {
      if (action === "confirm") { if (pending) await confirm(pending); return; }
      if (!onNetwork) return;
      await verifyVenue(client, market);
      const block = await client.getBlock();
      if (action === "quote") {
        setQuote(null);
        const [[expected], allowance] = await Promise.all([
          client.readContract({ address: market.quoter.address, abi: BASE_SPOT_QUOTER_ABI,
            functionName: "quoteExactInputSingle", args: [{ tokenIn: input.address, tokenOut: output.address, amountIn: atoms, fee: market.fee, sqrtPriceLimitX96: BigInt(0) }] }),
          client.readContract({ address: input.address, abi: erc20Abi, functionName: "allowance", args: [owner, market.router] }),
        ]);
        const minOut = expected * (BigInt(10_000) - BigInt(slippage)) / BigInt(10_000);
        if (minOut <= BigInt(0)) throw new Error("The pool cannot quote this size.");
        setQuote({ side, amountIn: atoms, expectedOut: expected, minOut, deadline: block.timestamp + BigInt(180), approvalRequired: allowance < atoms });
        return;
      }
      if (!quote || quote.side !== side || quote.amountIn !== atoms) return;
      if (block.timestamp >= quote.deadline) { setQuote(null); throw new Error("Quote expired. Get a new quote."); }
      const [available, allowance] = await Promise.all([
        client.readContract({ address: input.address, abi: erc20Abi, functionName: "balanceOf", args: [owner] }),
        client.readContract({ address: input.address, abi: erc20Abi, functionName: "allowance", args: [owner, market.router] }),
      ]);
      if (available < atoms) throw new Error("The wallet no longer has the quoted input balance.");
      const approval = allowance < atoms;
      if (approval !== quote.approvalRequired) {
        setQuote(null);
        throw new Error("Token allowance changed. Get a fresh quote.");
      }
      const tx = approval ? { to: input.address, value: "0", data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [market.router, atoms] }) }
        : testnetSpotTransaction(market, owner, side, atoms, quote.minOut, quote.deadline);
      await client.call({ account: owner, to: tx.to, data: tx.data });
      const connected = getConnection(config);
      if (connected.address?.toLowerCase() !== owner.toLowerCase() || connected.chainId !== market.chainId) throw new Error("The wallet or network changed.");
      const hash = await wallet.sendTransaction(domain, tx) as Hex;
      const submission = { hash, purpose: approval ? "approval" : "swap", quote } as const;
      setPending(submission);
      await confirm(submission);
    } catch (error) {
      setStatus(error instanceof Error && "shortMessage" in error && typeof error.shortMessage === "string" ? error.shortMessage
        : error instanceof Error ? error.message : "Spot action unavailable.");
    } finally { lock.current = false; setBusy(false); }
  }

  function updateDraft(changes: Partial<Draft>) {
    setDraft({ ...draft, ...changes });
    setQuote(null);
  }

  const filled = result?.fill;
  const resultAssets = result ? testnetSpotAssets(market, result.side) : null;
  const locked = busy || wallet.switching || pending !== null;
  const presets = side === "buy" ? ["10", "25", "100", "250"] : ["0.001", "0.005", "0.01", "0.05"];
  const message = status ?? (!onNetwork ? wallet.error : null);
  return <form className={spot.form} onSubmit={(event) => {
    event.preventDefault();
    if (!owner) modal.open("evm");
    else if (onNetwork && !quote && atoms > BigInt(0) && !locked) void run("quote");
  }}>
    <div className={spot.formBody}>
    <div className={spot.sides} role="group" aria-label="Side">
      {(["buy", "sell"] as const).map((value) => <button key={value} data-side={value} type="button" aria-pressed={side === value} disabled={locked}
        onClick={() => { if (value !== side) updateDraft({ side: value, size: value === "buy" ? "25" : "0.005" }); }}>{value === "buy" ? "Buy WETH" : "Sell WETH"}</button>)}
    </div>
    <div className={spot.chips} role="group" aria-label="Network">
      {(["base", "arbitrum"] as const).map((value) => <button key={value} type="button" aria-pressed={domain === value} disabled={locked} onClick={() => setDomain(value)}>{NETWORKS[value]}</button>)}
    </div>
    <div className={spot.field}><label htmlFor="spot-amount">You pay {balance !== undefined ? <small>Balance {formatUnits(balance, input.decimals)} {input.symbol}</small> : null}</label>
      <div className={spot.amountField}><input id="spot-amount" value={size} inputMode="decimal" maxLength={27} disabled={locked} onChange={(e) => updateDraft({ size: e.target.value })} /><em>{input.symbol}</em></div></div>
    <div className={spot.chips} role="group" aria-label="Amount presets">
      {presets.map((value) => <button key={value} type="button" aria-pressed={size === value} disabled={locked} onClick={() => updateDraft({ size: value })}>{value}</button>)}
    </div>
    <span className={spot.field}>Slippage tolerance</span>
    <div className={spot.chips} role="group" aria-label="Slippage">
      {[["25", "0.25%"], ["50", "0.5%"], ["100", "1%"]].map(([value, label]) => <button key={value} type="button" aria-pressed={slippage === value} disabled={locked}
        onClick={() => updateDraft({ slippage: value })}>{label}</button>)}
    </div>
    <dl className={spot.summary}>
      <div><dt>You receive{outputBalance !== undefined ? <small>Balance {formatUnits(outputBalance, output.decimals)} {output.symbol}</small> : null}</dt><dd>{quote ? `${formatUnits(quote.expectedOut, output.decimals)} ${output.symbol}` : "-"}</dd></div>
      <div><dt>Minimum received</dt><dd>{quote ? `${formatUnits(quote.minOut, output.decimals)} ${output.symbol}` : "-"}</dd></div>
      <div><dt>Pool fee</dt><dd>{market.fee / 10_000}%</dd></div>
      <div><dt>Quote expires</dt><dd>{quote ? new Date(Number(quote.deadline) * 1_000).toLocaleTimeString() : "-"}</dd></div>
    </dl>
    {quote && !enough ? <p className={spot.note}>The wallet balance is unavailable or below the required input.</p> : null}
    {pending ? <div className={spot.links}><button type="button" disabled={busy} onClick={() => void run("confirm")}>Check confirmation</button>
      <a href={`${explorer}/tx/${pending.hash}`} target="_blank" rel="noreferrer">Pending transaction</a></div> : null}
    {message ? <p className={spot.status} role="status">{message}</p> : null}
    {result && resultAssets ? <div className={spot.status}>
      {filled ? <p>Spent {formatUnits(filled.spent, resultAssets.input.decimals)} {resultAssets.input.symbol}, received {formatUnits(filled.received, resultAssets.output.decimals)} {resultAssets.output.symbol}. L2 execution gas {formatUnits(filled.gas, 18)} ETH</p> : null}
      <a href={`${explorer}/tx/${result.hash}`} target="_blank" rel="noreferrer">View receipt</a>
    </div> : null}
    <p className={spot.note}><Link href="/portfolio#balances-title">Get test balances</Link></p>
    </div>
    <div className={spot.actionDock}>
    {!owner ? <button type="submit" className={spot.primary}>Connect EVM wallet</button>
      : !client ? <button type="button" className={spot.primary} disabled>{network} RPC unavailable</button>
      : pending ? <button type="button" className={spot.primary} disabled>Confirmation pending</button>
      : !onNetwork ? <button type="button" className={spot.primary} disabled={locked} onClick={() => {
        setStatus(null);
        void wallet.switchNetwork(domain);
      }}>{wallet.switching ? "Switching network" : `Switch to ${network}`}</button>
      : quote ? <button type="button" className={spot.primary} disabled={locked || !enough} onClick={() => void run("swap")}>
        {wallet.awaitingWallet ? "Confirm in your wallet" : busy ? "Preparing transaction" : quote.approvalRequired ? `Approve ${input.symbol}` : side === "buy" ? "Swap to WETH" : "Swap WETH"}
      </button>
      : <button type="submit" className={spot.primary} disabled={locked || atoms === BigInt(0)}>{busy ? "Getting quote" : "Get quote"}</button>}
    </div>
  </form>;
}
