"use client";

import { ARBITRUM_SEPOLIA_SPOT_V1, BASE_SEPOLIA_SPOT_V1, BASE_SPOT_FACTORY_ABI, BASE_SPOT_QUOTER_ABI, BASE_SPOT_ROUTER_ABI,
  testnetSpotAssets, testnetSpotTransaction, type BaseSpotSide, type TestnetSpotMarket } from "@naryx/sdk";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useRef, useState } from "react";
import { decodeEventLog, encodeFunctionData, erc20Abi, formatUnits, keccak256, parseUnits, type Address, type Hex } from "viem";
import { useConfig } from "wagmi";
import { getConnection, getPublicClient } from "wagmi/actions";
import { EVM_CHAINS, type EvmDomain } from "@/features/wallet/evm-config";
import { useEvmWallet } from "@/features/wallet/evm-wallet";
import { useWalletModal } from "@/features/wallet/wallet-modal";
import styles from "./market-workspace.module.css";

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

type Quote = { side: BaseSpotSide; amountIn: bigint; expectedOut: bigint; minOut: bigint; deadline: bigint };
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
  const modal = useWalletModal();
  const config = useConfig();
  const [domain, setDomain] = useState<EvmDomain>("base");
  const client = readClient(config, domain);
  return <section id="spot" className={styles.panel} aria-labelledby="spot-title">
    <div className={styles.panelHead}><h2 id="spot-title">Spot trading</h2><span>WETH / {MARKETS[domain].quote.symbol} / {NETWORKS[domain]}</span></div>
    {!owner ? <div className={`${styles.actionRow} ${styles.predictControls}`}><button type="button" onClick={() => modal.open("evm")}>Connect EVM wallet</button></div>
      : <SpotTicket key={`${owner}:${domain}`} client={client} owner={owner} domain={domain} setDomain={setDomain} />}
  </section>;
}

function SpotTicket({ client, owner, domain, setDomain }: { client: SpotReadClient | undefined; owner: Address;
  domain: EvmDomain; setDomain: (domain: EvmDomain) => void }) {
  const wallet = useEvmWallet();
  const config = useConfig();
  const market = MARKETS[domain];
  const network = NETWORKS[domain];
  const explorer = EXPLORERS[domain];
  const [side, setSide] = useState<BaseSpotSide>("buy");
  const [size, setSize] = useState("25");
  const [slippage, setSlippage] = useState("50");
  const [quote, setQuote] = useState<Quote | null>(null);
  const [pending, setPending] = useState<Submission | null>(null);
  const [result, setResult] = useState<{ hash: Hex; fill: Fill | null; side: BaseSpotSide } | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const { input, output } = testnetSpotAssets(market, side);
  const snapshot = useQuery({ queryKey: ["spot-balances", domain, owner], enabled: client !== undefined, queryFn: async () => {
    if (!client || await client.getChainId() !== market.chainId) throw new Error(`Expected ${network}.`);
    return readAccount(client, market, owner);
  }, refetchInterval: 30_000, retry: false });
  const atoms = /^(?:0|[1-9]\d{0,7})(?:\.\d{1,18})?$/.test(size) && (size.split(".")[1]?.length ?? 0) <= input.decimals
    ? parseUnits(size, input.decimals) : BigInt(0);
  const balance = snapshot.data?.[side === "buy" ? 1 : 0];
  const enough = balance !== undefined && atoms <= balance;

  async function confirm(submission: Submission) {
    if (!client) return;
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
    if (lock.current || !client) return;
    lock.current = true;
    setBusy(true);
    setStatus(null);
    try {
      if (action === "confirm") { if (pending) await confirm(pending); return; }
      await verifyVenue(client, market);
      const block = await client.getBlock();
      if (action === "quote") {
        setQuote(null);
        const [expected] = await client.readContract({ address: market.quoter.address, abi: BASE_SPOT_QUOTER_ABI,
          functionName: "quoteExactInputSingle", args: [{ tokenIn: input.address, tokenOut: output.address, amountIn: atoms, fee: market.fee, sqrtPriceLimitX96: BigInt(0) }] });
        const minOut = expected * (BigInt(10_000) - BigInt(slippage)) / BigInt(10_000);
        if (minOut <= BigInt(0)) throw new Error("The pool cannot quote this size.");
        setQuote({ side, amountIn: atoms, expectedOut: expected, minOut, deadline: block.timestamp + BigInt(180) });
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

  const filled = result?.fill;
  const resultAssets = result ? testnetSpotAssets(market, result.side) : null;
  return <>
    <form className={styles.predictControls} onSubmit={(event) => { event.preventDefault(); if (atoms > BigInt(0) && !busy && !pending) void run("quote"); }}>
      <label className={styles.field}>Network <select value={domain} disabled={busy || pending !== null} onChange={(event) => setDomain(event.target.value === "arbitrum" ? "arbitrum" : "base")}>
        <option value="base">Base Sepolia</option><option value="arbitrum">Arbitrum Sepolia</option>
      </select></label>
      <label className={styles.field}>Side <select value={side} disabled={busy || pending !== null} onChange={(e) => {
        const value = e.target.value === "sell" ? "sell" : "buy";
        setSide(value); setSize(value === "buy" ? "25" : "0.005"); setQuote(null);
      }}><option value="buy">Buy WETH</option><option value="sell">Sell WETH</option></select></label>
      <label className={styles.field}>{input.symbol} to spend <input value={size} inputMode="decimal" maxLength={27} disabled={busy || pending !== null} onChange={(e) => { setSize(e.target.value); setQuote(null); }} /></label>
      <label className={styles.field}>Slippage <select value={slippage} disabled={busy || pending !== null} onChange={(e) => { setSlippage(e.target.value); setQuote(null); }}>
        <option value="25">0.25%</option><option value="50">0.50%</option><option value="100">1.00%</option>
      </select></label>
      <button type="submit" disabled={!client || busy || pending !== null || atoms === BigInt(0)}>Preview swap</button>
    </form>
    {!client ? <p className={styles.notice}>{network} RPC is unavailable.</p> : null}
    {snapshot.data ? <p className={styles.caption}>Wallet {formatUnits(snapshot.data[0], 18)} WETH / {formatUnits(snapshot.data[1], 6)} {market.quote.symbol}. <Link href="/portfolio#balances-title">Test balances</Link></p> : null}
    {quote ? <div className={styles.predictReview}>
      <dl className={styles.stats}><div><dt>Maximum input</dt><dd>{formatUnits(quote.amountIn, input.decimals)} {input.symbol}</dd></div>
        <div><dt>Expected output</dt><dd>{formatUnits(quote.expectedOut, output.decimals)} {output.symbol}</dd></div>
        <div><dt>Minimum output</dt><dd>{formatUnits(quote.minOut, output.decimals)} {output.symbol}</dd></div></dl>
      <p>Quote expires {new Date(Number(quote.deadline) * 1_000).toLocaleTimeString()}. The pool&apos;s {market.fee / 10_000}% fee is included. Network gas is separate.</p>
      {!enough ? <p className={styles.notice}>The wallet balance is unavailable or below the required input.</p> : null}
      <div className={styles.actionRow}>{wallet.onChain(domain)
        ? <button type="button" disabled={busy || pending !== null || !enough} onClick={() => void run("swap")}>Approve exact input or sign swap</button>
        : <button type="button" disabled={busy || pending !== null} onClick={() => void wallet.switchNetwork(domain)}>Switch to {network}</button>}</div>
    </div> : null}
    {pending ? <div className={styles.actionRow}><button type="button" disabled={busy} onClick={() => void run("confirm")}>Check confirmation</button>
      <a href={`${explorer}/tx/${pending.hash}`} target="_blank" rel="noreferrer">View pending transaction</a></div> : null}
    {status ? <p className={styles.notice} role="status">{status}</p> : null}
    {result && resultAssets ? <div className={styles.predictReview}>
      {filled ? <p>Spent {formatUnits(filled.spent, resultAssets.input.decimals)} {resultAssets.input.symbol} / Received {formatUnits(filled.received, resultAssets.output.decimals)} {resultAssets.output.symbol} / L2 execution gas {formatUnits(filled.gas, 18)} ETH</p> : null}
      <a href={`${explorer}/tx/${result.hash}`} target="_blank" rel="noreferrer">View {network} receipt</a>
    </div> : null}
  </>;
}
