"use client";

import { AAVE_BASE_SEPOLIA, AAVE_POOL_ABI, AAVE_PROVIDER_ABI, AAVE_RESERVE_ABI, aaveSepoliaLoanTransaction, type AaveSepoliaAction } from "@naryx/sdk";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { erc20Abi, formatUnits, parseUnits, type Address } from "viem";
import { useConfig } from "wagmi";
import { getConnection } from "wagmi/actions";
import { baseSepoliaReadClient, type BaseSepoliaReadClient } from "@/features/wallet/evm-config";
import { useEvmWallet } from "@/features/wallet/evm-wallet";
import { useWalletModal } from "@/features/wallet/wallet-modal";
import { AaveLoanTransition } from "./aave-loan-transition";
import styles from "./market-workspace.module.css";

const MARKET = AAVE_BASE_SEPOLIA;
const ACTIONS = { supply: "Supply WETH", borrow: "Borrow test USDC", repay: "Repay debt", withdraw: "Withdraw WETH" } as const;

async function readLoan(client: BaseSepoliaReadClient, owner: Address, minimumBlock?: bigint) {
  const [chainId, pool, weth, usdc, code] = await Promise.all([
    client.getChainId(), client.readContract({ address: MARKET.provider, abi: AAVE_PROVIDER_ABI, functionName: "getPool" }),
    client.readContract({ address: MARKET.dataProvider, abi: AAVE_RESERVE_ABI, functionName: "getReserveTokensAddresses", args: [MARKET.weth] }),
    client.readContract({ address: MARKET.dataProvider, abi: AAVE_RESERVE_ABI, functionName: "getReserveTokensAddresses", args: [MARKET.usdc] }),
    client.getCode({ address: MARKET.pool }),
  ]);
  if (chainId !== MARKET.chainId || !code || pool.toLowerCase() !== MARKET.pool.toLowerCase()
    || weth[0].toLowerCase() !== MARKET.aWeth.toLowerCase() || usdc[2].toLowerCase() !== MARKET.debtUsdc.toLowerCase()) {
    throw new Error("The Aave Base Sepolia pool or reserve identity changed.");
  }
  const currentBlock = await client.getBlockNumber({ cacheTime: 0 });
  const blockNumber = minimumBlock !== undefined && minimumBlock > currentBlock ? minimumBlock : currentBlock;
  const balance = (token: Address) => client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [owner], blockNumber });
  const allowance = (token: Address) => client.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [owner, MARKET.pool], blockNumber });
  const [account, wethBalance, usdcBalance, supply, debt, wethAllowance, usdcAllowance] = await Promise.all([
    client.readContract({ address: MARKET.pool, abi: AAVE_POOL_ABI, functionName: "getUserAccountData", args: [owner], blockNumber }),
    balance(MARKET.weth), balance(MARKET.usdc), balance(MARKET.aWeth), balance(MARKET.debtUsdc), allowance(MARKET.weth), allowance(MARKET.usdc),
  ]);
  return { health: account[5], totalDebt: account[1], wethBalance, usdcBalance, supply, debt, wethAllowance, usdcAllowance };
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
  const [pending, setPending] = useState<string | null>(null);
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
  const balanceLimit = data ? choice === "supply" ? data.wethBalance : choice === "withdraw" ? data.supply
    : choice === "repay" ? (data.debt < data.usdcBalance ? data.debt : data.usdcBalance) : null : BigInt(0);
  const needsApproval = data !== undefined && (choice === "supply" ? data.wethAllowance < atoms : choice === "repay" && data.usdcAllowance < atoms);
  const valid = atoms > BigInt(0) && (balanceLimit === null || atoms <= balanceLimit) && data !== undefined && !loan.isError;

  async function refreshAfter(blockNumber: bigint) {
    if (!client) throw new Error("Base Sepolia balance reads are unavailable.");
    await queryClient.cancelQueries({ queryKey });
    const snapshot = await readLoan(client, owner, blockNumber);
    queryClient.setQueryData(queryKey, snapshot);
    return snapshot;
  }

  async function submit() {
    if (!client || !valid || lock.current || pending !== null || !wallet.onChain("base")) return;
    lock.current = true;
    setBusy(true);
    setMessage(null);
    try {
      const fresh = await readLoan(client, owner);
      const approval = choice === "supply" ? fresh.wethAllowance < atoms : choice === "repay" && fresh.usdcAllowance < atoms;
      if (approval !== needsApproval) { await loan.refetch(); throw new Error("The allowance changed. Review the refreshed action."); }
      if ((choice === "supply" && atoms > fresh.wethBalance) || (choice === "withdraw" && atoms > fresh.supply)
        || (choice === "repay" && (atoms > fresh.usdcBalance || atoms > fresh.debt))) throw new Error("The balance or debt changed. Refresh before signing.");
      const tx = aaveSepoliaLoanTransaction(choice, owner, atoms, approval);
      await client.call({ account: owner, to: tx.to, data: tx.data });
      if (!active.current) return;
      const liveWallet = getConnection(config);
      if (liveWallet.address?.toLowerCase() !== owner.toLowerCase() || liveWallet.chainId !== MARKET.chainId) {
        throw new Error("The wallet or network changed. Review the selected account.");
      }
      const hash = await wallet.sendTransaction("base", tx);
      setPending(hash);
      const receipt = await wallet.waitForReceiptIdentity("base", hash);
      setPending(null);
      if (!receipt.success) throw new Error("Base Sepolia rejected the transaction.");
      setConfirmed(receipt.transactionHash);
      const next = await client.getTransactionReceipt({ hash: receipt.transactionHash as `0x${string}` })
        .then((mined) => refreshAfter(mined.blockNumber)).catch(() => null);
      if (!next) { setMessage("Transaction confirmed. The refreshed balance is unavailable."); return; }
      setMessage(approval ? "Allowance confirmed. Review and submit the lending action."
        : choice === "repay" ? `Repayment confirmed. Variable debt is now ${shown(next.debt, 6)} test USDC.`
          : `${ACTIONS[choice]} confirmed. Balances refreshed.`);
      if (!approval) setInput("");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Unable to complete this testnet action."); }
    finally { lock.current = false; setBusy(false); }
  }

  async function reconcile() {
    if (!client || pending === null || busy) return;
    setBusy(true);
    try {
      const receipt = await wallet.waitForReceiptIdentity("base", pending);
      setPending(null);
      if (!receipt.success) { setMessage("The transaction failed on Base Sepolia."); return; }
      setConfirmed(receipt.transactionHash);
      const refreshed = await client.getTransactionReceipt({ hash: receipt.transactionHash as `0x${string}` })
        .then((mined) => refreshAfter(mined.blockNumber)).catch(() => null);
      setMessage(refreshed ? "Transaction confirmed and balances refreshed." : "Transaction confirmed. The refreshed balance is unavailable.");
    } catch { setMessage("Still waiting for confirmation. Check the transaction before retrying."); }
    finally { setBusy(false); }
  }

  return <>
    <dl className={styles.stats}><div><dt>Wallet WETH</dt><dd>{shown(data?.wethBalance, 18)}</dd></div>
      <div><dt>Wallet test USDC</dt><dd>{shown(data?.usdcBalance, 6)}</dd></div><div><dt>Supplied WETH</dt><dd>{shown(data?.supply, 18)}</dd></div>
      <div><dt>Variable debt (test USDC)</dt><dd>{shown(data?.debt, 6)}</dd></div>
      <div><dt>Health factor</dt><dd>{data?.totalDebt === BigInt(0) ? "No debt" : shown(data?.health, 18)}</dd></div></dl>
    {loan.isError ? <p className={styles.notice}>Aave pool or reserve data couldn&apos;t be verified.</p> : null}
    <div className={styles.predictControls}>
      <label className={styles.field}>Action <select value={choice} disabled={busy || pending !== null} onChange={(e) => { setChoice(e.target.value as AaveSepoliaAction); setInput(""); }}>
        {Object.entries(ACTIONS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select></label>
      <label className={styles.field}>Amount ({usesWeth ? "WETH" : "test USDC"}) <input value={input} inputMode="decimal" maxLength={27} disabled={busy || pending !== null} onChange={(e) => setInput(e.target.value)} /></label>
      {wallet.onChain("base") ? <button type="button" disabled={!valid || busy || pending !== null} onClick={() => void submit()}>{busy ? "Working" : needsApproval ? "Approve exact amount" : ACTIONS[choice]}</button>
        : <button type="button" disabled={busy} onClick={() => void wallet.switchNetwork("base")}>Switch to Base Sepolia</button>}
      {pending ? <button type="button" disabled={busy} onClick={() => void reconcile()}>Check confirmation</button> : null}
    </div>
    {message ? <p className={styles.notice} role="status">{message}</p> : null}
    {pending ? <a className={styles.eventLink} href={`https://sepolia.basescan.org/tx/${pending}`} target="_blank" rel="noreferrer">View pending transaction</a> : null}
    {pending === null && confirmed ? <a className={styles.eventLink} href={`https://sepolia.basescan.org/tx/${confirmed}`} target="_blank" rel="noreferrer">View confirmed transaction</a> : null}
    <p className={styles.caption}>Supply Base Sepolia WETH and use the Aave test-USDC reserve. The pool enforces its own borrowing, collateral, and liquidation rules.</p>
    <AaveLoanTransition client={client} owner={owner} position={loan.isError ? undefined : data} refresh={refreshAfter} />
  </>;
}
