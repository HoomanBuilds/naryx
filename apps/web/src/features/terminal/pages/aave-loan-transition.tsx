"use client";

import { AAVE_BASE_SEPOLIA, AAVE_TRANSITION_ABI, aaveTransitionTransaction, type AaveTransitionLimits } from "@naryx/sdk";
import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { decodeEventLog, encodeFunctionData, erc20Abi, formatUnits, isAddress, keccak256, parseUnits, type Address, type Hex } from "viem";
import { useConfig } from "wagmi";
import { getConnection } from "wagmi/actions";
import type { BaseSepoliaReadClient } from "@/features/wallet/evm-config";
import { useEvmWallet } from "@/features/wallet/evm-wallet";
import styles from "./market-workspace.module.css";

const MARKET = AAVE_BASE_SEPOLIA;
const fields = [
  { id: "repayAtoms", label: "Repay (test USDC)", decimals: 6, initial: "" },
  { id: "releaseAtoms", label: "Withdraw (WETH)", decimals: 18, initial: "0" },
  { id: "minimumCashAtoms", label: "Keep in wallet (test USDC)", decimals: 6, initial: "0" },
  { id: "minimumSuppliedAtoms", label: "Keep supplied (WETH)", decimals: 18, initial: "0" },
  { id: "maximumDebtAtoms", label: "Maximum remaining debt (test USDC)", decimals: 6, initial: "" },
  { id: "minimumHealth", label: "Minimum health factor", decimals: 18, initial: "1.05" },
] as const;

const configuredAddress = process.env.NEXT_PUBLIC_NARYX_AAVE_TRANSITION_ADDRESS ?? "";
const configuredHash = process.env.NEXT_PUBLIC_NARYX_AAVE_TRANSITION_CODE_HASH?.toLowerCase() ?? "";
const deployment = isAddress(configuredAddress) && /^0x[0-9a-f]{64}$/.test(configuredHash) ? configuredAddress : null;

type Bounds = Omit<AaveTransitionLimits, "deadline">;
type Position = { usdcBalance: bigint; supply: bigint; debt: bigint };
type Pending = { hash: Hex; purpose: "approval" | "settlement" };
type Result = ReturnType<typeof resultOf>;

function resultOf(receipt: Awaited<ReturnType<BaseSepoliaReadClient["getTransactionReceipt"]>>, address: Address, owner: Address) {
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== address.toLowerCase()) continue;
    try {
      const result = decodeEventLog({ abi: AAVE_TRANSITION_ABI, eventName: "TransitionSettled", data: log.data, topics: log.topics });
      if (result.args.owner.toLowerCase() === owner.toLowerCase()) return result.args;
    } catch { continue; }
  }
  return null;
}

function readBounds(input: Record<string, string>): Bounds | null {
  const result = {} as Bounds;
  for (const { id, decimals } of fields) {
    const text = input[id];
    if (!text || !/^(?:0|[1-9]\d{0,9})(?:\.\d{1,18})?$/.test(text) || (text.split(".")[1]?.length ?? 0) > decimals) return null;
    result[id] = parseUnits(text, decimals);
  }
  return result.minimumHealth >= BigInt(10) ** BigInt(18) && result.repayAtoms > BigInt(0) ? result : null;
}

async function readRelease(client: BaseSepoliaReadClient, address: Address, owner: Address) {
  if (await client.getChainId() !== MARKET.chainId) throw new Error("The transition requires Base Sepolia.");
  const bytecode = await client.getCode({ address });
  if (!bytecode || keccak256(bytecode) !== configuredHash) throw new Error("The reviewed transition code is unavailable.");
  const allowance = (token: Address) => client.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [owner, address] });
  const [usdc, aWeth] = await Promise.all([allowance(MARKET.usdc), allowance(MARKET.aWeth)]);
  return { usdc, aWeth };
}

export function AaveLoanTransition({ client, owner, position, refresh }: {
  client: BaseSepoliaReadClient | undefined; owner: Address; position: Position | undefined; refresh: (blockNumber: bigint) => Promise<unknown>;
}) {
  if (!deployment || !client) return <p className={styles.caption}>Combined repayment and withdrawal requires a qualified Base Sepolia release.</p>;
  return <TransitionForm client={client} address={deployment} owner={owner} position={position} refresh={refresh} />;
}

function TransitionForm({ client, address, owner, position, refresh }: {
  client: BaseSepoliaReadClient; address: Address; owner: Address; position: Position | undefined; refresh: (blockNumber: bigint) => Promise<unknown>;
}) {
  const wallet = useEvmWallet();
  const config = useConfig();
  const [form, setForm] = useState<Record<string, string>>(() => Object.fromEntries(fields.map((field) => [field.id, field.initial])));
  const [review, setReview] = useState<Bounds | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [settled, setSettled] = useState<{ hash: Hex; result: Result } | null>(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const release = useQuery({ queryKey: ["aave-transition", address, owner], queryFn: () => readRelease(client, address, owner), retry: false });
  const proposed = readBounds(form);
  const affordable = !!(proposed && position && proposed.repayAtoms <= position.debt
    && proposed.repayAtoms + proposed.minimumCashAtoms <= position.usdcBalance
    && proposed.releaseAtoms + proposed.minimumSuppliedAtoms <= position.supply);

  function nextApproval(grants: NonNullable<typeof release.data>, bounds: Bounds) {
    if (grants.usdc < bounds.repayAtoms) return { token: MARKET.usdc, atoms: bounds.repayAtoms, label: "Approve repayment USDC" };
    if (grants.aWeth < bounds.releaseAtoms) return { token: MARKET.aWeth, atoms: bounds.releaseAtoms, label: "Approve supplied WETH amount" };
    return null;
  }

  async function reconcile(transaction: Pending) {
    const identity = await wallet.waitForReceiptIdentity("base", transaction.hash);
    const hash = identity.transactionHash as Hex;
    if (!identity.success) {
      setPending(null);
      setMessage("The Base Sepolia transaction reverted.");
      return;
    }
    const receipt = await client.getTransactionReceipt({ hash });
    if (transaction.purpose === "settlement") {
      const result = resultOf(receipt, address, owner);
      setSettled({ hash, result });
      setReview(null);
      setMessage(result ? "Transition settled under the reviewed bounds." : "Transaction confirmed without a matching transition event. Check the receipt.");
    } else {
      setMessage("Allowance confirmed. Review the next wallet action.");
    }
    setPending(null);
    await Promise.all([refresh(receipt.blockNumber), release.refetch()]);
  }

  async function act() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setMessage(null);
    try {
      if (pending) { await reconcile(pending); return; }
      if (!review || !release.data) return;
      const fresh = await readRelease(client, address, owner);
      const approval = nextApproval(fresh, review);
      if (approval?.token !== nextApproval(release.data, review)?.token) {
        await release.refetch();
        throw new Error("An allowance changed. Review the updated wallet action.");
      }
      const tx = approval ? { to: approval.token, value: "0", data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [address, approval.atoms] }) }
        : aaveTransitionTransaction(address, { ...review, deadline: (await client.getBlock()).timestamp + BigInt(300) });
      await client.call({ account: owner, to: tx.to, data: tx.data });
      const current = getConnection(config);
      if (current.address?.toLowerCase() !== owner.toLowerCase() || current.chainId !== MARKET.chainId) throw new Error("The wallet or network changed.");
      const hash = await wallet.sendTransaction("base", tx) as Hex;
      const transaction = { hash, purpose: approval ? "approval" : "settlement" } as const;
      setPending(transaction);
      await reconcile(transaction);
    } catch (error) {
      setMessage(error instanceof Error && "shortMessage" in error && typeof error.shortMessage === "string" ? error.shortMessage
        : error instanceof Error ? error.message : "Unable to process the transition.");
    } finally { lock.current = false; setBusy(false); }
  }

  const approval = review && release.data ? nextApproval(release.data, review) : null;
  return <details className={styles.rules}>
    <summary>Repay and release collateral together</summary>
    <p>Fund the repayment with wallet test USDC. The transaction checks remaining USDC, WETH collateral, variable debt and account health before it settles.</p>
    {release.isError ? <p className={styles.notice}>The transition release could not be verified.</p> : null}
    <form className={styles.predictControls} onSubmit={(event) => { event.preventDefault(); if (affordable) { setReview(proposed); setSettled(null); setMessage(null); } }}>
      {fields.map(({ id, label }) => <label className={styles.field} key={id}>{label}
        <input value={form[id]} inputMode="decimal" maxLength={29} disabled={busy || pending !== null} onChange={(event) => {
          setForm({ ...form, [id]: event.target.value }); setReview(null); setMessage(null);
        }} />
      </label>)}
      <button type="submit" disabled={!affordable || !release.data || release.isError || busy || pending !== null}>Review transition</button>
    </form>
    {proposed && position && !affordable ? <p className={styles.caption}>The repayment or withdrawal exceeds the current balances after your requested reserves.</p> : null}
    {review ? <div className={styles.predictReview}>
      <strong>Review limits</strong>
      <dl className={styles.stats}>{fields.map(({ id, label, decimals }) => <div key={id}><dt>{label}</dt><dd>{formatUnits(review[id], decimals)}</dd></div>)}</dl>
      <p>Each approval is a separate wallet transaction. Settlement has a five-minute signing window and pays withdrawn WETH to your wallet.</p>
      <div className={styles.actionRow}>{wallet.onChain("base")
        ? <button type="button" disabled={busy || pending !== null || release.isError} onClick={() => void act()}>{approval?.label ?? "Sign transition"}</button>
        : <button type="button" disabled={busy || pending !== null} onClick={() => void wallet.switchNetwork("base")}>Switch to Base Sepolia</button>}
      </div>
    </div> : null}
    {pending ? <div className={styles.actionRow}><button type="button" disabled={busy} onClick={() => void act()}>Check confirmation</button>
      <a href={`https://sepolia.basescan.org/tx/${pending.hash}`} target="_blank" rel="noreferrer">View pending transaction</a></div> : null}
    {message ? <p className={styles.notice} role="status">{message}</p> : null}
    {settled ? <div className={styles.predictReview}>
      {settled.result ? <dl className={styles.stats}>
        <div><dt>Repaid</dt><dd>{formatUnits(settled.result.repaid, 6)} test USDC</dd></div>
        <div><dt>Returned</dt><dd>{formatUnits(settled.result.released, 18)} WETH</dd></div>
        <div><dt>Remaining debt</dt><dd>{formatUnits(settled.result.variableDebtAfter, 6)} test USDC</dd></div>
        <div><dt>Wallet balance</dt><dd>{formatUnits(settled.result.cashAfter, 6)} test USDC</dd></div>
        <div><dt>Supplied</dt><dd>{formatUnits(settled.result.suppliedAfter, 18)} WETH</dd></div>
      </dl> : null}
      <a href={`https://sepolia.basescan.org/tx/${settled.hash}`} target="_blank" rel="noreferrer">View Base Sepolia receipt</a>
    </div> : null}
  </details>;
}
