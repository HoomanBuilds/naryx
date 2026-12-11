"use client";

import Link from "next/link";
import { AAVE_BASE_SEPOLIA, AAVE_POOL_ABI, AAVE_PROVIDER_ABI, AAVE_RESERVE_ABI, BASE_SEPOLIA_AAVE_USDC_SPOT_V1,
  BASE_SPOT_FACTORY_ABI, BASE_SPOT_POOL_ABI, BASE_SPOT_QUOTER_ABI, BASE_SPOT_ROUTER_ABI, aaveCrossAssetSwapTransaction,
  aaveSepoliaLoanTransaction, type AaveSepoliaAction } from "@naryx/sdk";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { decodeEventLog, decodeFunctionResult, encodeFunctionData, erc20Abi, formatUnits, parseUnits, type Address, type Hex } from "viem";
import { useConfig } from "wagmi";
import { getConnection } from "wagmi/actions";
import { baseSepoliaReadClient, type BaseSepoliaReadClient } from "@/features/wallet/evm-config";
import { useEvmWallet } from "@/features/wallet/evm-wallet";
import { useWalletModal } from "@/features/wallet/wallet-modal";
import { AaveLoanTransition } from "./aave-loan-transition";
import styles from "./market-workspace.module.css";

const MARKET = AAVE_BASE_SEPOLIA;
const ACTIONS = { supply: "Supply WETH", supplyUsdc: "Supply test USDC", borrow: "Borrow test USDC", repay: "Repay from wallet",
  repaySupplied: "Repay from supplied USDC", withdraw: "Withdraw WETH", withdrawUsdc: "Withdraw test USDC" } as const;
type Pending = { hash: Hex; action: AaveSepoliaAction; approved: boolean; amount: bigint };

async function readLoan(client: BaseSepoliaReadClient, owner: Address, minimumBlock?: bigint) {
  const [chainId, pool, weth, usdc, code] = await Promise.all([
    client.getChainId(), client.readContract({ address: MARKET.provider, abi: AAVE_PROVIDER_ABI, functionName: "getPool" }),
    client.readContract({ address: MARKET.dataProvider, abi: AAVE_RESERVE_ABI, functionName: "getReserveTokensAddresses", args: [MARKET.weth] }),
    client.readContract({ address: MARKET.dataProvider, abi: AAVE_RESERVE_ABI, functionName: "getReserveTokensAddresses", args: [MARKET.usdc] }),
    client.getCode({ address: MARKET.pool }),
  ]);
  if (chainId !== MARKET.chainId || !code || pool.toLowerCase() !== MARKET.pool.toLowerCase()
    || weth[0].toLowerCase() !== MARKET.aWeth.toLowerCase() || usdc[0].toLowerCase() !== MARKET.aUsdc.toLowerCase()
    || usdc[2].toLowerCase() !== MARKET.debtUsdc.toLowerCase()) {
    throw new Error("The Aave Base Sepolia pool or reserve identity changed.");
  }
  const currentBlock = await client.getBlockNumber({ cacheTime: 0 });
  const blockNumber = minimumBlock !== undefined && minimumBlock > currentBlock ? minimumBlock : currentBlock;
  const balance = (token: Address) => client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [owner], blockNumber });
  const allowance = (token: Address) => client.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [owner, MARKET.pool], blockNumber });
  const [account, wethBalance, usdcBalance, supply, usdcSupply, debt, wethAllowance, usdcAllowance] = await Promise.all([
    client.readContract({ address: MARKET.pool, abi: AAVE_POOL_ABI, functionName: "getUserAccountData", args: [owner], blockNumber }),
    balance(MARKET.weth), balance(MARKET.usdc), balance(MARKET.aWeth), balance(MARKET.aUsdc), balance(MARKET.debtUsdc),
    allowance(MARKET.weth), allowance(MARKET.usdc),
  ]);
  return { health: account[5], totalDebt: account[1], wethBalance, usdcBalance, supply, usdcSupply, debt, wethAllowance, usdcAllowance };
}

type Loan = Awaited<ReturnType<typeof readLoan>>;

function actionLimit(choice: AaveSepoliaAction, data: Loan) {
  switch (choice) {
    case "supply": return data.wethBalance;
    case "supplyUsdc": return data.usdcBalance;
    case "withdraw": return data.supply;
    case "withdrawUsdc": return data.usdcSupply;
    case "repay": return data.debt < data.usdcBalance ? data.debt : data.usdcBalance;
    case "repaySupplied": return data.debt < data.usdcSupply ? data.debt : data.usdcSupply;
    case "borrow": return null;
  }
}

function requiresApproval(choice: AaveSepoliaAction, data: Loan, amount: bigint) {
  if (choice === "supply") return data.wethAllowance < amount;
  return (choice === "supplyUsdc" || choice === "repay") && data.usdcAllowance < amount;
}

function observedRepayment(logs: Awaited<ReturnType<BaseSepoliaReadClient["getTransactionReceipt"]>>["logs"], owner: Address, submitted: Pending) {
  for (const log of logs) {
    if (log.address.toLowerCase() !== MARKET.pool.toLowerCase()) continue;
    try {
      const { args } = decodeEventLog({ abi: AAVE_POOL_ABI, eventName: "Repay", data: log.data, topics: log.topics });
      if (args.reserve.toLowerCase() === MARKET.usdc.toLowerCase() && args.user.toLowerCase() === owner.toLowerCase()
        && args.repayer.toLowerCase() === owner.toLowerCase() && args.useATokens === (submitted.action === "repaySupplied")
        && args.amount > BigInt(0) && args.amount <= submitted.amount) return args.amount;
    } catch { continue; }
  }
  return null;
}

function loanAtoms(value: string, decimals: number) {
  if (!/^(?:0|[1-9]\d{0,7})(?:\.\d{1,18})?$/.test(value) || (value.split(".")[1]?.length ?? 0) > decimals) return BigInt(0);
  return parseUnits(value, decimals);
}

function shown(value: bigint | undefined, places: number) {
  if (value === undefined) return "Unavailable";
  const [whole, decimals] = formatUnits(value, places).split(".");
  return decimals ? `${whole}.${decimals.slice(0, 6)}` : whole;
}

type CrossQuote = { amountIn: bigint; expectedOut: bigint; minOut: bigint; deadline: bigint };
type CrossPending = { hash: Hex; purpose: "withdraw" | "swap-approval" | "swap" | "repay-approval" | "repay"; amountIn?: bigint; repayAmount?: bigint };
type CrossSwap = { hash: Hex; spent: bigint; received: bigint };
const CROSS_ASSET = BASE_SEPOLIA_AAVE_USDC_SPOT_V1;

function sameCrossAddress(left: string, right: string) {
  return left.toLowerCase() === right.toLowerCase();
}

async function verifyCrossAssetVenue(client: BaseSepoliaReadClient) {
  if (await client.getChainId() !== CROSS_ASSET.chainId) throw new Error("Cross-asset rescue requires Base Sepolia.");
  const [pool, token0, token1, liquidity, routerFactory, routerWeth] = await Promise.all([
    client.readContract({ address: CROSS_ASSET.factory.address, abi: BASE_SPOT_FACTORY_ABI, functionName: "getPool",
      args: [CROSS_ASSET.base.address, CROSS_ASSET.quote.address, CROSS_ASSET.fee] }),
    client.readContract({ address: CROSS_ASSET.pool, abi: BASE_SPOT_POOL_ABI, functionName: "token0" }),
    client.readContract({ address: CROSS_ASSET.pool, abi: BASE_SPOT_POOL_ABI, functionName: "token1" }),
    client.readContract({ address: CROSS_ASSET.pool, abi: BASE_SPOT_POOL_ABI, functionName: "liquidity" }),
    client.readContract({ address: CROSS_ASSET.router, abi: BASE_SPOT_ROUTER_ABI, functionName: "factory" }),
    client.readContract({ address: CROSS_ASSET.router, abi: BASE_SPOT_ROUTER_ABI, functionName: "WETH9" }),
  ]);
  if (!sameCrossAddress(pool, CROSS_ASSET.pool) || !sameCrossAddress(token0, CROSS_ASSET.base.address)
    || !sameCrossAddress(token1, CROSS_ASSET.quote.address) || liquidity <= BigInt(0)
    || !sameCrossAddress(routerFactory, CROSS_ASSET.factory.address) || !sameCrossAddress(routerWeth, CROSS_ASSET.base.address)) {
    throw new Error("The Base Sepolia WETH/USDC pool or router could not be verified.");
  }
}

function observedCrossAssetSwap(
  receipt: Awaited<ReturnType<BaseSepoliaReadClient["getTransactionReceipt"]>>,
  owner: Address,
  quote: CrossQuote,
): { spent: bigint; received: bigint } | null {
  let spent = BigInt(0);
  let received = BigInt(0);
  for (const log of receipt.logs) {
    if (!sameCrossAddress(log.address, CROSS_ASSET.base.address) && !sameCrossAddress(log.address, CROSS_ASSET.quote.address)) continue;
    try {
      const { args } = decodeEventLog({ abi: erc20Abi, eventName: "Transfer", data: log.data, topics: log.topics });
      if (sameCrossAddress(log.address, CROSS_ASSET.base.address) && sameCrossAddress(args.from, owner) && sameCrossAddress(args.to, CROSS_ASSET.pool)) spent += args.value;
      if (sameCrossAddress(log.address, CROSS_ASSET.quote.address) && sameCrossAddress(args.to, owner) && sameCrossAddress(args.from, CROSS_ASSET.pool)) received += args.value;
    } catch { continue; }
  }
  return spent > BigInt(0) && spent <= quote.amountIn && received >= quote.minOut ? { spent, received } : null;
}

export function AaveTestnetCredit() {
  const wallet = useEvmWallet();
  const modal = useWalletModal();
  const config = useConfig();
  const owner = wallet.account;
  return <section className={styles.panel} id="testnet-credit" aria-labelledby="credit-title">
    <div className={styles.panelHead}><h2 id="credit-title">Lending and debt repayment</h2><span>Aave V3 / Base Sepolia</span></div>
    {owner ? <LoanControls key={owner} client={baseSepoliaReadClient(config)} owner={owner} />
      : <div className={`${styles.actionRow} ${styles.predictControls}`}><button type="button" onClick={() => modal.open("evm")}>Connect EVM wallet</button></div>}
  </section>;
}

function CrossAssetRescue({ client, owner, data, refreshAfter }: {
  client: BaseSepoliaReadClient | undefined; owner: Address; data: Loan | undefined;
  refreshAfter: (blockNumber: bigint) => Promise<Loan>;
}) {
  const wallet = useEvmWallet();
  const config = useConfig();
  const [source, setSource] = useState<"wallet" | "supplied">("wallet");
  const [withdrawn, setWithdrawn] = useState(false);
  const [input, setInput] = useState("");
  const [quote, setQuote] = useState<CrossQuote | null>(null);
  const [pending, setPending] = useState<CrossPending | null>(null);
  const [swap, setSwap] = useState<CrossSwap | null>(null);
  const [repayAmount, setRepayAmount] = useState(BigInt(0));
  const [message, setMessage] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState<Hex | null>(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const atoms = loanAtoms(input, 18);
  const sourceLimit = data === undefined ? BigInt(0) : source === "supplied" ? data.supply : data.wethBalance;
  const canPreview = client !== undefined && data !== undefined && data.debt > BigInt(0)
    && atoms > BigInt(0) && atoms <= sourceLimit && !busy && pending === null;
  const swapAllowance = useQuery({ queryKey: ["cross-asset-weth-router-allowance", owner], enabled: client !== undefined, retry: false,
    queryFn: async () => {
      if (!client || await client.getChainId() !== CROSS_ASSET.chainId) throw new Error("Cross-asset rescue requires Base Sepolia.");
      return client.readContract({ address: CROSS_ASSET.base.address, abi: erc20Abi, functionName: "allowance", args: [owner, CROSS_ASSET.router] });
    } });

  async function sendCrossTransaction(tx: { to: Address; data: `0x${string}`; value?: string }, estimateGas: boolean) {
    if (!client) throw new Error("Base Sepolia transaction reads are unavailable.");
    const prepared = { to: tx.to, data: tx.data, value: tx.value ?? "0" };
    await client.call({ account: owner, to: prepared.to, data: prepared.data, value: BigInt(prepared.value) });
    const connected = getConnection(config);
    if (connected.address?.toLowerCase() !== owner.toLowerCase() || connected.chainId !== MARKET.chainId) {
      throw new Error("The wallet or network changed. Review the selected account.");
    }
    if (!estimateGas) return await wallet.sendTransaction("base", prepared) as Hex;
    const estimate = await client.estimateGas({ account: owner, to: prepared.to, data: prepared.data, value: BigInt(prepared.value) });
    const gas = (estimate * BigInt(125) + BigInt(99)) / BigInt(100);
    return await wallet.sendTransaction("base", { ...prepared, gas }) as Hex;
  }

  async function finish(submitted: CrossPending) {
    if (!client) throw new Error("Base Sepolia transaction reads are unavailable.");
    const identity = await wallet.waitForReceiptIdentity("base", submitted.hash);
    setPending(null);
    if (!identity.success) throw new Error("Base Sepolia rejected the transaction.");
    const hash = identity.transactionHash as Hex;
    setConfirmed(hash);
    const receipt = await client.getTransactionReceipt({ hash });
    if (submitted.purpose === "withdraw") {
      const fresh = await refreshAfter(receipt.blockNumber);
      setWithdrawn(true);
      setMessage(`Withdrew ${submitted.amountIn !== undefined ? shown(submitted.amountIn, 18) : ""} WETH collateral. Wallet WETH is now ${shown(fresh.wethBalance, 18)} and supplied WETH is ${shown(fresh.supply, 18)}. Sign the bounded swap next; the quote deadline still applies.`);
      return;
    }
    if (submitted.purpose === "swap-approval") {
      setMessage("WETH allowance confirmed. Sign the bounded swap when ready.");
      await swapAllowance.refetch();
      return;
    }
    if (submitted.purpose === "swap") {
      if (!quote) throw new Error("The reviewed swap quote is unavailable.");
      const fill = observedCrossAssetSwap(receipt, owner, quote);
      if (!fill) {
        setMessage("Swap confirmed, but the observed WETH/USDC transfers do not match the reviewed bounds. Review wallet balances before repaying.");
        await refreshAfter(receipt.blockNumber);
        return;
      }
      const fresh = await refreshAfter(receipt.blockNumber);
      const cap = [fill.received, fresh.debt, fresh.usdcBalance].reduce((lowest, value) => value < lowest ? value : lowest);
      setSwap({ hash, spent: fill.spent, received: fill.received });
      setQuote(null);
      setRepayAmount(cap);
      setInput("");
      setMessage(cap > BigInt(0)
        ? `Swap settled. Spent ${shown(fill.spent, 18)} WETH and received ${shown(fill.received, 6)} USDC. Review the exact repayment below.`
        : "Swap settled, but no amount is currently repayable after refreshing the loan. Review the updated balances.");
      return;
    }
    if (submitted.purpose === "repay-approval") {
      await refreshAfter(receipt.blockNumber);
      setMessage("USDC repayment allowance confirmed. Sign the Aave repayment when ready.");
      return;
    }
    const repaid = submitted.repayAmount !== undefined ? observedRepayment(receipt.logs, owner,
      { hash, action: "repay", approved: false, amount: submitted.repayAmount }) : null;
    const next = await refreshAfter(receipt.blockNumber);
    setMessage(repaid === null ? "Repayment confirmed, but the Aave Repay event could not be reconciled."
      : `Cross-asset rescue repaid ${shown(repaid, 6)} test USDC. Variable debt is now ${shown(next.debt, 6)} test USDC.`);
    if (repaid !== null) { setSwap(null); setRepayAmount(BigInt(0)); setWithdrawn(false); }
  }

  async function preview() {
    if (!client || lock.current) return;
    lock.current = true; setBusy(true); setMessage(null);
    try {
      await verifyCrossAssetVenue(client);
      const fresh = await readLoan(client, owner);
      if (fresh.debt <= BigInt(0)) throw new Error("There is no variable USDC debt to repay.");
      if (atoms <= BigInt(0)) throw new Error("Enter a positive WETH amount.");
      if (source === "supplied" && atoms > fresh.supply) throw new Error("Enter a WETH amount within your refreshed supplied WETH balance.");
      if (source === "wallet" && atoms > fresh.wethBalance) throw new Error("Enter a WETH amount within your refreshed wallet balance.");
      const [expectedOut] = await client.readContract({ address: CROSS_ASSET.quoter.address, abi: BASE_SPOT_QUOTER_ABI,
        functionName: "quoteExactInputSingle", args: [{ tokenIn: CROSS_ASSET.base.address, tokenOut: CROSS_ASSET.quote.address,
          amountIn: atoms, fee: CROSS_ASSET.fee, sqrtPriceLimitX96: BigInt(0) }] });
      const minOut = expectedOut * BigInt(9950) / BigInt(10_000);
      if (minOut <= BigInt(0)) throw new Error("The WETH/USDC pool cannot quote this size.");
      const block = await client.getBlock();
      setSwap(null); setRepayAmount(BigInt(0)); setWithdrawn(false);
      setQuote({ amountIn: atoms, expectedOut, minOut, deadline: block.timestamp + BigInt(180) });
      await swapAllowance.refetch();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Cross-asset quote unavailable."); }
    finally { lock.current = false; setBusy(false); }
  }

  async function swapStep() {
    if (!client || !quote || lock.current) return;
    lock.current = true; setBusy(true); setMessage(null);
    try {
      if (pending) { await finish(pending); return; }
      await verifyCrossAssetVenue(client);
      const block = await client.getBlock();
      if (block.timestamp >= quote.deadline) { setQuote(null); throw new Error("Swap quote expired. Preview a fresh quote."); }
      const fresh = await readLoan(client, owner);
      if (fresh.debt <= BigInt(0)) { setQuote(null); throw new Error("Variable USDC debt is no longer present. Start a fresh rescue review."); }
      if (source === "supplied" && !withdrawn) {
        if (quote.amountIn > fresh.supply) throw new Error("Your supplied WETH balance changed. Preview a smaller rescue.");
        const withdrawHash = await sendCrossTransaction(aaveSepoliaLoanTransaction("withdraw", owner, quote.amountIn, false), true);
        const withdrawSubmitted: CrossPending = { hash: withdrawHash, purpose: "withdraw", amountIn: quote.amountIn };
        setPending(withdrawSubmitted);
        await finish(withdrawSubmitted);
        return;
      }
      if (quote.amountIn > fresh.wethBalance) throw new Error("Your WETH balance changed. Preview a smaller swap.");
      const allowance = await client.readContract({ address: CROSS_ASSET.base.address, abi: erc20Abi,
        functionName: "allowance", args: [owner, CROSS_ASSET.router] });
      const approval = allowance < quote.amountIn;
      const tx = approval ? { to: CROSS_ASSET.base.address, value: "0",
          data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [CROSS_ASSET.router, quote.amountIn] }) }
        : aaveCrossAssetSwapTransaction(owner, quote.amountIn, quote.minOut, quote.deadline);
      const hash = await sendCrossTransaction(tx, !approval);
      const submitted: CrossPending = { hash, purpose: approval ? "swap-approval" : "swap" };
      setPending(submitted);
      await finish(submitted);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Cross-asset swap unavailable."); }
    finally { lock.current = false; setBusy(false); }
  }

  async function repayStep() {
    if (!client || !swap || lock.current) return;
    lock.current = true; setBusy(true); setMessage(null);
    try {
      if (pending) { await finish(pending); return; }
      const fresh = await readLoan(client, owner);
      const cap = [swap.received, fresh.debt, fresh.usdcBalance].reduce((lowest, value) => value < lowest ? value : lowest);
      if (cap !== repayAmount) {
        setRepayAmount(cap);
        throw new Error(cap > BigInt(0) ? "Debt or USDC balance changed. Review the updated repayment amount." : "No repayable USDC remains after refreshing the loan.");
      }
      const approval = fresh.usdcAllowance < repayAmount;
      const tx = aaveSepoliaLoanTransaction("repay", owner, repayAmount, approval);
      const hash = await sendCrossTransaction(tx, !approval);
      const submitted: CrossPending = { hash, purpose: approval ? "repay-approval" : "repay", repayAmount };
      setPending(submitted);
      await finish(submitted);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Cross-asset repayment unavailable."); }
    finally { lock.current = false; setBusy(false); }
  }

  async function reconcile() {
    if (!client || !pending || lock.current) return;
    lock.current = true; setBusy(true); setMessage(null);
    try { await finish(pending); }
    catch (error) { setMessage(error instanceof Error ? error.message : "Confirmation unavailable. Check the transaction before retrying."); }
    finally { lock.current = false; setBusy(false); }
  }

  const repayApproval = data !== undefined && data.usdcAllowance < repayAmount;
  return <details className={styles.rules}>
    <summary>Cross-asset rescue: sell WETH, then repay USDC debt</summary>
    <p>This guided rescue is not one atomic transaction. It can sell wallet WETH, or first withdraw supplied WETH collateral and sell that instead. It reconciles the observed swap transfers, then repays no more than the swap output, wallet USDC balance, and current variable debt. Aave enforces collateral health on any withdrawal while debt is open.</p>
    {swapAllowance.isError ? <p className={styles.notice}>The WETH router allowance could not be verified.</p> : null}
    <form className={styles.predictControls} onSubmit={(event) => { event.preventDefault(); if (canPreview) void preview(); }}>
      <label className={styles.field}>WETH source <select value={source} disabled={busy || pending !== null || swap !== null} onChange={(e) => {
        setSource(e.target.value === "supplied" ? "supplied" : "wallet"); setQuote(null); setWithdrawn(false); setMessage(null);
      }}><option value="wallet">Wallet WETH</option><option value="supplied">Supplied WETH collateral</option></select></label>
      <label className={styles.field}>{source === "supplied" ? "Supplied WETH to withdraw and sell" : "Wallet WETH to sell"} <input value={input} inputMode="decimal" maxLength={27} disabled={busy || pending !== null || swap !== null}
        onChange={(e) => { setInput(e.target.value); setQuote(null); setMessage(null); }} /></label>
      <button type="submit" disabled={!canPreview}>Preview rescue swap</button>
    </form>
    {data && data.debt <= BigInt(0) ? <p className={styles.caption}>No variable USDC debt is currently reported for this wallet.</p> : null}
    {quote ? <div className={styles.predictReview}>
      <dl className={styles.stats}>
        <div><dt>WETH to sell</dt><dd>{shown(quote.amountIn, 18)}</dd></div>
        <div><dt>Expected USDC</dt><dd>{shown(quote.expectedOut, 6)}</dd></div>
        <div><dt>Minimum USDC</dt><dd>{shown(quote.minOut, 6)}</dd></div>
        <div><dt>Current variable debt</dt><dd>{shown(data?.debt, 6)}</dd></div>
      </dl>
      <p>Quote expires {new Date(Number(quote.deadline) * 1_000).toLocaleTimeString()}. The pool fee is included; Aave repayment is a separate reviewed step after the swap settles.</p>
      <div className={styles.actionRow}>{wallet.onChain("base")
        ? <button type="button" disabled={busy || pending !== null} onClick={() => void swapStep()}>{busy ? "Working" : source === "supplied" && !withdrawn ? "Withdraw WETH collateral" : swapAllowance.data !== undefined && swapAllowance.data < quote.amountIn ? "Approve WETH for swap" : "Sign WETH swap"}</button>
        : <button type="button" disabled={busy || pending !== null} onClick={() => void wallet.switchNetwork("base")}>Switch to Base Sepolia</button>}</div>
    </div> : null}
    {swap ? <div className={styles.predictReview}>
      <dl className={styles.stats}>
        <div><dt>WETH spent</dt><dd>{shown(swap.spent, 18)}</dd></div>
        <div><dt>USDC received</dt><dd>{shown(swap.received, 6)}</dd></div>
        <div><dt>Repayment to review</dt><dd>{shown(repayAmount, 6)}</dd></div>
      </dl>
      <div className={styles.actionRow}>{wallet.onChain("base")
        ? <button type="button" disabled={busy || pending !== null || repayAmount <= BigInt(0)} onClick={() => void repayStep()}>{busy ? "Working" : repayApproval ? "Approve USDC repayment" : "Repay USDC debt"}</button>
        : <button type="button" disabled={busy || pending !== null} onClick={() => void wallet.switchNetwork("base")}>Switch to Base Sepolia</button>}</div>
    </div> : null}
    {pending ? <div className={styles.actionRow}><button type="button" disabled={busy} onClick={() => void reconcile()}>Check confirmation</button>
      <a href={`https://sepolia.basescan.org/tx/${pending.hash}`} target="_blank" rel="noreferrer">View pending transaction</a></div> : null}
    {message ? <p className={styles.notice} role="status">{message}</p> : null}
    {pending === null && confirmed ? <a href={`https://sepolia.basescan.org/tx/${confirmed}`} target="_blank" rel="noreferrer">View confirmed transaction</a> : null}
  </details>;
}

function LoanControls({ client, owner }: { client: BaseSepoliaReadClient | undefined; owner: Address }) {
  const wallet = useEvmWallet();
  const config = useConfig();
  const queryClient = useQueryClient();
  const [choice, setChoice] = useState<AaveSepoliaAction>("repay");
  const [healthAlert, setHealthAlert] = useState<string>(() => {
    try { return localStorage.getItem("naryx.aave-health-alert.v1") ?? "1.10"; } catch { return "1.10"; }
  });
  const [input, setInput] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const active = useRef(false);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const queryKey = ["aave-base-sepolia-loan", owner] as const;
  const loan = useQuery({ queryKey, enabled: client !== undefined,
    refetchInterval: 25_000, retry: false, queryFn: () => readLoan(client!, owner) });
  const data = loan.data;
  const usesWeth = choice === "supply" || choice === "withdraw";
  const decimals = usesWeth ? 18 : 6;
  const atoms = loanAtoms(input, decimals);
  const balanceLimit = data ? actionLimit(choice, data) : BigInt(0);
  const needsApproval = data !== undefined && requiresApproval(choice, data, atoms);
  const valid = atoms > BigInt(0) && (balanceLimit === null || atoms <= balanceLimit) && data !== undefined && !loan.isError;

  async function refreshAfter(blockNumber: bigint) {
    if (!client) throw new Error("Base Sepolia balance reads are unavailable.");
    await queryClient.cancelQueries({ queryKey });
    const snapshot = await readLoan(client, owner, blockNumber);
    queryClient.setQueryData(queryKey, snapshot);
    return snapshot;
  }

  async function finish(submitted: Pending) {
    if (!client) throw new Error("Base Sepolia balance reads are unavailable.");
    const identity = await wallet.waitForReceiptIdentity("base", submitted.hash);
    setPending(null);
    if (!identity.success) throw new Error("Base Sepolia rejected the transaction.");
    const hash = identity.transactionHash as Hex;
    setConfirmed(hash);
    if (!submitted.approved) setInput("");
    const mined = await client.getTransactionReceipt({ hash }).catch(() => null);
    const next = mined ? await refreshAfter(mined.blockNumber).catch(() => null) : null;
    if (submitted.approved) {
      setMessage(next ? "Allowance confirmed. Review and submit the lending action." : "Allowance transaction confirmed. Refresh your balances before continuing.");
    } else if (submitted.action === "repay" || submitted.action === "repaySupplied") {
      const repaid = mined ? observedRepayment(mined.logs, owner, submitted) : null;
      const source = submitted.action === "repaySupplied" ? " from supplied USDC" : "";
      setMessage(repaid === null ? "Transaction confirmed. A matching Aave repayment could not be reconciled."
        : `Repaid ${shown(repaid, 6)} test USDC${source}. ${next ? `Variable debt is now ${shown(next.debt, 6)} test USDC.` : "The updated balance is unavailable."}`);
    } else {
      setMessage(next ? `${ACTIONS[submitted.action]} confirmed. Balances refreshed.` : "Transaction confirmed. The refreshed balance is unavailable.");
    }
  }

  async function submit() {
    if (!client || !valid || lock.current || pending !== null || !wallet.onChain("base")) return;
    lock.current = true;
    setBusy(true);
    setMessage(null);
    try {
      const fresh = await readLoan(client, owner);
      const approval = requiresApproval(choice, fresh, atoms);
      if (approval !== needsApproval) { await loan.refetch(); throw new Error("The allowance changed. Review the refreshed action."); }
      const limit = actionLimit(choice, fresh);
      if (limit !== null && atoms > limit) { await loan.refetch(); throw new Error("The balance or debt changed. Refresh before signing."); }
      const tx = aaveSepoliaLoanTransaction(choice, owner, atoms, approval);
      const preview = await client.call({ account: owner, to: tx.to, data: tx.data });
      if (!approval && choice === "repaySupplied" && (!preview.data || decodeFunctionResult({ abi: AAVE_POOL_ABI,
        functionName: "repayWithATokens", data: preview.data }) !== atoms)) throw new Error("Aave cannot repay the full reviewed amount. Refresh and choose a smaller amount.");
      const estimate = approval ? undefined : await client.estimateGas({ account: owner, to: tx.to, data: tx.data });
      // Aave can accrue interest between the estimate and the next block.
      const gas = estimate === undefined ? undefined : (estimate * BigInt(125) + BigInt(99)) / BigInt(100);
      if (!active.current) return;
      const liveWallet = getConnection(config);
      if (liveWallet.address?.toLowerCase() !== owner.toLowerCase() || liveWallet.chainId !== MARKET.chainId) {
        throw new Error("The wallet or network changed. Review the selected account.");
      }
      const hash = await wallet.sendTransaction("base", gas === undefined ? tx : { ...tx, gas }) as Hex;
      const submitted = { hash, action: choice, approved: approval, amount: atoms };
      setPending(submitted);
      await finish(submitted);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Unable to complete this testnet action."); }
    finally { lock.current = false; setBusy(false); }
  }

  async function reconcile() {
    if (!client || pending === null || lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      await finish(pending);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Confirmation unavailable. Check the transaction before retrying."); }
    finally { lock.current = false; setBusy(false); }
  }

  const validHealthAlert = /^(?:1|2|3)(?:\.\d{1,4})?$/.test(healthAlert);
  const healthThreshold = validHealthAlert ? parseUnits(healthAlert, 18) : null;
  const healthAlertActive = data !== undefined && data.totalDebt > BigInt(0) && healthThreshold !== null && data.health < healthThreshold;
  useEffect(() => {
    try {
      if (/^(?:1|2|3)(?:\.\d{1,4})?$/.test(healthAlert)) localStorage.setItem("naryx.aave-health-alert.v1", healthAlert);
    } catch { /* The in-session threshold still applies. */ }
  }, [healthAlert]);

  return <>
    <dl className={styles.stats}><div><dt>Wallet WETH</dt><dd>{shown(data?.wethBalance, 18)}</dd></div>
      <div><dt>Wallet test USDC</dt><dd>{shown(data?.usdcBalance, 6)}</dd></div><div><dt>Supplied WETH</dt><dd>{shown(data?.supply, 18)}</dd></div>
      <div><dt>Supplied test USDC</dt><dd>{shown(data?.usdcSupply, 6)}</dd></div>
      <div><dt>Variable debt (test USDC)</dt><dd>{shown(data?.debt, 6)}</dd></div>
      <div><dt>Health factor</dt><dd>{data?.totalDebt === BigInt(0) ? "No debt" : shown(data?.health, 18)}</dd></div></dl>
    {loan.isError ? <p className={styles.notice}>Aave pool or reserve data couldn&apos;t be verified.</p> : null}
    {data && data.debt > BigInt(0) ? <div className={styles.predictControls}>
      <label className={styles.field}>Alert if health factor below <input value={healthAlert} inputMode="decimal" maxLength={8}
        onChange={(e) => setHealthAlert(e.target.value)} aria-invalid={!validHealthAlert} /></label>
      <Link href="/events?category=economics">Macro events for variable-rate debt</Link>
    </div> : null}
    {healthAlertActive ? <p className={styles.notice} role="alert">Health factor is below your {healthAlert} alert limit. Review repayment or the cross-asset rescue below before the pool can liquidate.</p> : null}
    <div className={styles.predictControls}>
      <label className={styles.field}>Action <select value={choice} disabled={busy || pending !== null} onChange={(e) => { setChoice(e.target.value as AaveSepoliaAction); setInput(""); }}>
        {Object.entries(ACTIONS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select></label>
      <label className={styles.field}>Amount ({usesWeth ? "WETH" : "test USDC"}) <input value={input} inputMode="decimal" maxLength={27} disabled={busy || pending !== null} onChange={(e) => setInput(e.target.value)} /></label>
      {wallet.onChain("base") ? <button type="button" disabled={!valid || busy || pending !== null} onClick={() => void submit()}>{busy ? "Working" : needsApproval ? "Approve exact amount" : ACTIONS[choice]}</button>
        : <button type="button" disabled={busy} onClick={() => void wallet.switchNetwork("base")}>Switch to Base Sepolia</button>}
      {pending ? <button type="button" disabled={busy} onClick={() => void reconcile()}>Check confirmation</button> : null}
    </div>
    {choice === "repaySupplied" ? <p className={styles.caption}>Aave reduces your supplied USDC and variable USDC debt in one transaction. Your wallet USDC and WETH positions are unchanged by this call.</p> : null}
    {message ? <p className={styles.notice} role="status">{message}</p> : null}
    {pending ? <a className={styles.eventLink} href={`https://sepolia.basescan.org/tx/${pending.hash}`} target="_blank" rel="noreferrer">View pending transaction</a> : null}
    {pending === null && confirmed ? <a className={styles.eventLink} href={`https://sepolia.basescan.org/tx/${confirmed}`} target="_blank" rel="noreferrer">View confirmed transaction</a> : null}
    <p className={styles.caption}>Supply Base Sepolia WETH and use the Aave test-USDC reserve. The pool enforces its own borrowing, collateral, and liquidation rules.</p>
    <CrossAssetRescue client={client} owner={owner} data={loan.isError ? undefined : data} refreshAfter={refreshAfter} />
    <AaveLoanTransition client={client} owner={owner} position={loan.isError ? undefined : data} refresh={refreshAfter} />
  </>;
}
