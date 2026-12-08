"use client";

import { BASE_SEPOLIA_SPOT_V1, BASE_SPOT_FACTORY_ABI, BASE_SPOT_QUOTER_ABI, BASE_SPOT_ROUTER_ABI,
  baseSepoliaSpotAssets, baseSepoliaSpotTransaction, type BaseSpotSide } from "@naryx/sdk";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useRef, useState } from "react";
import { decodeEventLog, encodeFunctionData, erc20Abi, formatUnits, keccak256, parseUnits, type Address, type Hex } from "viem";
import { useConfig } from "wagmi";
import { getConnection } from "wagmi/actions";
import { baseSepoliaReadClient, type BaseSepoliaReadClient } from "@/features/wallet/evm-config";
import { useEvmWallet } from "@/features/wallet/evm-wallet";
import { useWalletModal } from "@/features/wallet/wallet-modal";
import styles from "./market-workspace.module.css";

const MARKET = BASE_SEPOLIA_SPOT_V1;
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const pairs = [MARKET.base, MARKET.quote, MARKET.factory, MARKET.pool, MARKET.quoter];

async function verifyVenue(client: BaseSepoliaReadClient) {
  if (await client.getChainId() !== MARKET.chainId) throw new Error("Spot swaps require Base Sepolia.");
  const [code, routerFactory, routerWeth, pool] = await Promise.all([
    Promise.all(pairs.map((entry) => client.getCode({ address: entry.address }))),
    client.readContract({ address: MARKET.router, abi: BASE_SPOT_ROUTER_ABI, functionName: "factory" }),
    client.readContract({ address: MARKET.router, abi: BASE_SPOT_ROUTER_ABI, functionName: "WETH9" }),
    client.readContract({ address: MARKET.factory.address, abi: BASE_SPOT_FACTORY_ABI, functionName: "getPool", args: [MARKET.base.address, MARKET.quote.address, MARKET.fee] }),
  ]);
  if (code.some((value, index) => !value || keccak256(value) !== pairs[index]?.codeHash)
    || !same(routerFactory, MARKET.factory.address) || !same(routerWeth, MARKET.base.address) || !same(pool, MARKET.pool.address)) {
    throw new Error("The published Base Sepolia pool or router could not be verified.");
  }
}

function readAccount(client: BaseSepoliaReadClient, owner: Address) {
  const balance = (token: Address) => client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [owner] });
  return Promise.all([balance(MARKET.base.address), balance(MARKET.quote.address)]);
}

type Quote = { side: BaseSpotSide; amountIn: bigint; expectedOut: bigint; minOut: bigint; deadline: bigint };
type Submission = { hash: Hex; purpose: "approval" | "swap"; quote: Quote };
type Fill = { spent: bigint; received: bigint; gas: bigint };

function observedSwap(receipt: Awaited<ReturnType<BaseSepoliaReadClient["getTransactionReceipt"]>>, owner: Address, quote: Quote): Fill | null {
  const { input, output } = baseSepoliaSpotAssets(quote.side);
  let spent = BigInt(0);
  let received = BigInt(0);
  for (const log of receipt.logs) {
    if (!same(log.address, input.address) && !same(log.address, output.address)) continue;
    try {
      const { args } = decodeEventLog({ abi: erc20Abi, eventName: "Transfer", data: log.data, topics: log.topics });
      if (same(log.address, input.address) && same(args.from, owner) && same(args.to, MARKET.pool.address)) spent += args.value;
      if (same(log.address, output.address) && same(args.to, owner) && same(args.from, MARKET.pool.address)) received += args.value;
    } catch { continue; }
  }
  return spent > BigInt(0) && spent <= quote.amountIn && received >= quote.minOut
    ? { spent, received, gas: receipt.gasUsed * receipt.effectiveGasPrice } : null;
}

export function BaseSepoliaSpot() {
  const owner = useEvmWallet().account;
  const modal = useWalletModal();
  const config = useConfig();
  const client = baseSepoliaReadClient(config);
  return <section id="spot" className={styles.panel} aria-labelledby="spot-title">
    <div className={styles.panelHead}><h2 id="spot-title">Spot trading</h2><span>WETH / Naryx test USDC / Base Sepolia</span></div>
    {!owner ? <div className={`${styles.actionRow} ${styles.predictControls}`}><button type="button" onClick={() => modal.open("evm")}>Connect EVM wallet</button></div>
      : client ? <SpotTicket key={owner} client={client} owner={owner} /> : <p className={styles.notice}>Base Sepolia RPC is unavailable.</p>}
  </section>;
}

function SpotTicket({ client, owner }: { client: BaseSepoliaReadClient; owner: Address }) {
  const wallet = useEvmWallet();
  const config = useConfig();
  const [side, setSide] = useState<BaseSpotSide>("buy");
  const [size, setSize] = useState("25");
  const [slippage, setSlippage] = useState("50");
  const [quote, setQuote] = useState<Quote | null>(null);
  const [pending, setPending] = useState<Submission | null>(null);
  const [result, setResult] = useState<{ hash: Hex; fill: Fill | null; side: BaseSpotSide } | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const { input, output } = baseSepoliaSpotAssets(side);
  const snapshot = useQuery({ queryKey: ["base-sepolia-spot-balances", owner], queryFn: async () => {
    if (await client.getChainId() !== MARKET.chainId) throw new Error("Expected Base Sepolia.");
    return readAccount(client, owner);
  }, refetchInterval: 30_000, retry: false });
  const atoms = /^(?:0|[1-9]\d{0,7})(?:\.\d{1,18})?$/.test(size) && (size.split(".")[1]?.length ?? 0) <= input.decimals
    ? parseUnits(size, input.decimals) : BigInt(0);
  const balance = snapshot.data?.[side === "buy" ? 1 : 0];
  const enough = balance !== undefined && atoms <= balance;

  async function confirm(submission: Submission) {
    const confirmation = await wallet.waitForReceiptIdentity("base", submission.hash);
    if (!confirmation.success) { setPending(null); setStatus("The transaction reverted on Base Sepolia."); return; }
    if (submission.purpose === "swap") {
      const hash = confirmation.transactionHash as Hex;
      const receipt = await client.getTransactionReceipt({ hash });
      const fill = observedSwap(receipt, owner, submission.quote);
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
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setStatus(null);
    try {
      if (action === "confirm") { if (pending) await confirm(pending); return; }
      await verifyVenue(client);
      const block = await client.getBlock();
      if (action === "quote") {
        setQuote(null);
        const [expected] = await client.readContract({ address: MARKET.quoter.address, abi: BASE_SPOT_QUOTER_ABI,
          functionName: "quoteExactInputSingle", args: [{ tokenIn: input.address, tokenOut: output.address, amountIn: atoms, fee: MARKET.fee, sqrtPriceLimitX96: BigInt(0) }] });
        const minOut = expected * (BigInt(10_000) - BigInt(slippage)) / BigInt(10_000);
        if (minOut <= BigInt(0)) throw new Error("The pool cannot quote this size.");
        setQuote({ side, amountIn: atoms, expectedOut: expected, minOut, deadline: block.timestamp + BigInt(180) });
        return;
      }
      if (!quote || quote.side !== side || quote.amountIn !== atoms) return;
      if (block.timestamp >= quote.deadline) { setQuote(null); throw new Error("Quote expired. Get a new quote."); }
      const [available, allowance] = await Promise.all([
        client.readContract({ address: input.address, abi: erc20Abi, functionName: "balanceOf", args: [owner] }),
        client.readContract({ address: input.address, abi: erc20Abi, functionName: "allowance", args: [owner, MARKET.router] }),
      ]);
      if (available < atoms) throw new Error("The wallet no longer has the quoted input balance.");
      const approval = allowance < atoms;
      const tx = approval ? { to: input.address, value: "0", data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [MARKET.router, atoms] }) }
        : baseSepoliaSpotTransaction(owner, side, atoms, quote.minOut, quote.deadline);
      await client.call({ account: owner, to: tx.to, data: tx.data });
      const connected = getConnection(config);
      if (connected.address?.toLowerCase() !== owner.toLowerCase() || connected.chainId !== MARKET.chainId) throw new Error("The wallet or network changed.");
      const hash = await wallet.sendTransaction("base", tx) as Hex;
      const submission = { hash, purpose: approval ? "approval" : "swap", quote } as const;
      setPending(submission);
      await confirm(submission);
    } catch (error) {
      setStatus(error instanceof Error && "shortMessage" in error && typeof error.shortMessage === "string" ? error.shortMessage
        : error instanceof Error ? error.message : "Spot action unavailable.");
    } finally { lock.current = false; setBusy(false); }
  }

  const filled = result?.fill;
  const resultAssets = result ? baseSepoliaSpotAssets(result.side) : null;
  return <>
    <form className={styles.predictControls} onSubmit={(event) => { event.preventDefault(); if (atoms > BigInt(0) && !busy && !pending) void run("quote"); }}>
      <label className={styles.field}>Side <select value={side} disabled={busy || pending !== null} onChange={(e) => {
        const value = e.target.value === "sell" ? "sell" : "buy";
        setSide(value); setSize(value === "buy" ? "25" : "0.005"); setQuote(null);
      }}><option value="buy">Buy WETH</option><option value="sell">Sell WETH</option></select></label>
      <label className={styles.field}>{input.symbol} to spend <input value={size} inputMode="decimal" maxLength={27} disabled={busy || pending !== null} onChange={(e) => { setSize(e.target.value); setQuote(null); }} /></label>
      <label className={styles.field}>Slippage <select value={slippage} disabled={busy || pending !== null} onChange={(e) => { setSlippage(e.target.value); setQuote(null); }}>
        <option value="25">0.25%</option><option value="50">0.50%</option><option value="100">1.00%</option>
      </select></label>
      <button type="submit" disabled={busy || pending !== null || atoms === BigInt(0)}>Preview swap</button>
    </form>
    {snapshot.data ? <p className={styles.caption}>Wallet: {formatUnits(snapshot.data[0], 18)} WETH / {formatUnits(snapshot.data[1], 6)} Naryx test USDC. <Link href="/portfolio#balances-title">Get test funds</Link></p> : null}
    {quote ? <div className={styles.predictReview}>
      <dl className={styles.stats}><div><dt>Maximum input</dt><dd>{formatUnits(quote.amountIn, input.decimals)} {input.symbol}</dd></div>
        <div><dt>Expected output</dt><dd>{formatUnits(quote.expectedOut, output.decimals)} {output.symbol}</dd></div>
        <div><dt>Minimum output</dt><dd>{formatUnits(quote.minOut, output.decimals)} {output.symbol}</dd></div></dl>
      <p>Quote expires {new Date(Number(quote.deadline) * 1_000).toLocaleTimeString()}. The pool&apos;s 0.05% fee is included. Network gas is separate.</p>
      {!enough ? <p className={styles.notice}>The wallet balance is unavailable or below the required input.</p> : null}
      <div className={styles.actionRow}>{wallet.onChain("base")
        ? <button type="button" disabled={busy || pending !== null || !enough} onClick={() => void run("swap")}>Approve exact input or sign swap</button>
        : <button type="button" disabled={busy || pending !== null} onClick={() => void wallet.switchNetwork("base")}>Switch to Base Sepolia</button>}</div>
    </div> : null}
    {pending ? <div className={styles.actionRow}><button type="button" disabled={busy} onClick={() => void run("confirm")}>Check confirmation</button>
      <a href={`https://sepolia.basescan.org/tx/${pending.hash}`} target="_blank" rel="noreferrer">View pending transaction</a></div> : null}
    {status ? <p className={styles.notice} role="status">{status}</p> : null}
    {result && resultAssets ? <div className={styles.predictReview}>
      {filled ? <p>Spent {formatUnits(filled.spent, resultAssets.input.decimals)} {resultAssets.input.symbol} / Received {formatUnits(filled.received, resultAssets.output.decimals)} {resultAssets.output.symbol} / L2 execution gas {formatUnits(filled.gas, 18)} ETH</p> : null}
      <a href={`https://sepolia.basescan.org/tx/${result.hash}`} target="_blank" rel="noreferrer">View Base Sepolia receipt</a>
    </div> : null}
  </>;
}
