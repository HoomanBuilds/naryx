"use client";

import Link from "next/link";
import { AAVE_BASE_SEPOLIA, AAVE_POOL_ABI, AAVE_PROVIDER_ABI, AAVE_RESERVE_ABI, aaveSepoliaLoanTransaction, type AaveSepoliaAction } from "@naryx/sdk";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { decodeEventLog, decodeFunctionResult, erc20Abi, formatUnits, parseUnits, type Address, type Hex } from "viem";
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

function LoanControls({ client, owner }: { client: BaseSepoliaReadClient | undefined; owner: Address }) {
  const wallet = useEvmWallet();
  const config = useConfig();
  const queryClient = useQueryClient();
  const [choice, setChoice] = useState<AaveSepoliaAction>("repay");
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

  return <>
    <dl className={styles.stats}><div><dt>Wallet WETH</dt><dd>{shown(data?.wethBalance, 18)}</dd></div>
      <div><dt>Wallet test USDC</dt><dd>{shown(data?.usdcBalance, 6)}</dd></div><div><dt>Supplied WETH</dt><dd>{shown(data?.supply, 18)}</dd></div>
      <div><dt>Supplied test USDC</dt><dd>{shown(data?.usdcSupply, 6)}</dd></div>
      <div><dt>Variable debt (test USDC)</dt><dd>{shown(data?.debt, 6)}</dd></div>
      <div><dt>Health factor</dt><dd>{data?.totalDebt === BigInt(0) ? "No debt" : shown(data?.health, 18)}</dd></div></dl>
    {loan.isError ? <p className={styles.notice}>Aave pool or reserve data couldn&apos;t be verified.</p> : null}
    {data && data.debt > BigInt(0) ? <div className={`${styles.actionRow} ${styles.predictControls}`}>
      <Link href="/events?category=economics">Macro events for variable-rate debt</Link>
    </div> : null}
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
    <AaveLoanTransition client={client} owner={owner} position={loan.isError ? undefined : data} refresh={refreshAfter} />
  </>;
}
