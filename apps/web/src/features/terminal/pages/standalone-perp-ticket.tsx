"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { formatUnits } from "viem";
import { useSolanaWallet } from "@/features/wallet/solana-wallet";
import { useWalletModal } from "@/features/wallet/wallet-modal";
import { getStandalonePerpQuote, NATIVE_PERP_LOT_ATOMS, NATIVE_PERP_MARKET, NATIVE_PERP_QUOTE_DECIMALS, NATIVE_PERP_TICK_ATOMS, reviewStandalonePerpTransaction,
  unsignedAtoms, type PerpAction, type PerpQuote } from "./standalone-perp-wallet";
import { useMarketWorkspace } from "./use-market-workspace";
import styles from "./market-workspace.module.css";

type Market = { market: string; lotAtoms: string; tickAtomsPerLot: string; quoteDecimals: number; oraclePricePerLot: string | null;
  openingsPaused: boolean; walletAtoms: string; marginAtoms: string; lots: string; initialized: boolean; delegated: boolean; faucet: boolean };
type Submission = { signature: string; blockHeight: number; intent: string | null };
type Confirmation = { state: "pending" | "confirmed" | "failed" | "expired"; cashChange?: string | null; feeLamports?: number;
  trade?: { lots: string; fillPricePerLot: string; feeAtoms: string; positionLots: string; marginAtoms: string } };
const PATH = "/v1/workspace/native-perp";
const CHANGE = "naryx-standalone-perp-submission";
const memory = new Map<string, string>();
const LABELS: Record<PerpAction, string> = { long: "Buy SOL perp", short: "Sell SOL perp", close: "Close position", claim: "Claim test USDC",
  deposit: "Deposit collateral", withdraw: "Withdraw collateral" };

function subscribe(notify: () => void) {
  window.addEventListener(CHANGE, notify);
  window.addEventListener("storage", notify);
  return () => { window.removeEventListener(CHANGE, notify); window.removeEventListener("storage", notify); };
}

function read(key: string) {
  try { return localStorage.getItem(key) ?? memory.get(key) ?? null; } catch { return memory.get(key) ?? null; }
}

function submission(raw: string | null): Submission | null {
  try {
    const record = JSON.parse(raw ?? "null") as Submission | null;
    return record && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(record.signature) && Number.isSafeInteger(record.blockHeight) && record.blockHeight > 0
      && (record.intent === null || /^[0-9a-f]{64}$/.test(record.intent)) ? record : null;
  } catch { return null; }
}

function save(key: string, next: Submission) {
  const encoded = JSON.stringify(next);
  memory.set(key, encoded);
  try { localStorage.setItem(key, encoded); } catch { /* Keep the submitted signature for this session. */ }
  window.dispatchEvent(new Event(CHANGE));
}

function amount(value: string, decimals: number) {
  if (!/^(?:0|[1-9]\d{0,10})(?:\.\d{1,9})?$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  if (fraction.length > decimals) return null;
  return BigInt(whole! + fraction.padEnd(decimals, "0"));
}

function shown(atoms: string | bigint | null | undefined, decimals: number) {
  return atoms == null || !/^-?\d{1,30}$/.test(atoms.toString()) ? "Unavailable" : formatUnits(BigInt(atoms), decimals);
}

function sol(lots: string) { return shown(BigInt(lots) * NATIVE_PERP_LOT_ATOMS, 9); }
function usdPerSol(pricePerLot: string | null) {
  return pricePerLot === null ? "Unavailable" : shown(BigInt(pricePerLot) * BigInt(1_000_000_000) / NATIVE_PERP_LOT_ATOMS, 6);
}

export function StandalonePerpTicket({ baseUrl }: { baseUrl: string | null }) {
  const owner = useSolanaWallet().selectedAccount?.address;
  const modal = useWalletModal();
  const market = useMarketWorkspace<Market>(baseUrl, owner ? `${PATH}?${new URLSearchParams({ owner })}` : PATH, 12_000);
  const view = market.data?.market === NATIVE_PERP_MARKET && market.data.lotAtoms === NATIVE_PERP_LOT_ATOMS.toString()
    && market.data.tickAtomsPerLot === NATIVE_PERP_TICK_ATOMS.toString() && market.data.quoteDecimals === NATIVE_PERP_QUOTE_DECIMALS ? market.data : null;
  return <section className={styles.panel} id="naryx-test-perp" aria-labelledby="naryx-test-perp-title">
    <div className={styles.panelHead}><h2 id="naryx-test-perp-title">Trade SOL perpetuals</h2><span>Naryx test market / Solana Devnet</span></div>
    {market.loading ? <p className={styles.notice}>Reading the reviewed test market.</p> : null}
    {market.error ? <p className={styles.notice}>The reviewed test market is unavailable.</p> : null}
    {view ? <dl className={styles.stats}>
      <div><dt>Pyth SOL / USD</dt><dd>{usdPerSol(view.oraclePricePerLot)}</dd></div>
      <div><dt>Minimum lot (SOL)</dt><dd>{shown(view.lotAtoms, 9)}</dd></div>
      <div><dt>Opens</dt><dd>{view.openingsPaused ? "Paused" : view.oraclePricePerLot ? "Available" : "Awaiting oracle"}</dd></div>
    </dl> : null}
    {owner && baseUrl && view ? <PerpControls key={owner} baseUrl={baseUrl} owner={owner} view={view} stale={!!market.error} /> : null}
    {!owner && view ? <div className={`${styles.actionRow} ${styles.predictControls}`}><button type="button" onClick={() => modal.open("solana")}>Connect Solana wallet</button></div> : null}
  </section>;
}

function PerpControls({ baseUrl, owner, view, stale }: { baseUrl: string; owner: string; view: Market; stale: boolean }) {
  const wallet = useSolanaWallet();
  const historyKey = `naryx.standalone-perp.devnet.${owner}`;
  const readCurrent = useCallback(() => read(historyKey), [historyKey]);
  const journal = submission(useSyncExternalStore(subscribe, readCurrent, () => null));
  const path = journal ? `${PATH}/status?${new URLSearchParams({ owner, signature: journal.signature, blockHeight: String(journal.blockHeight),
    ...(journal.intent ? { intent: journal.intent } : {}) })}` : null;
  const status = useMarketWorkspace<Confirmation>(baseUrl, path, 5_000);
  const waiting = journal !== null && (status.data === null || status.data.state === "pending");
  const [action, select] = useState<PerpAction>(() => view.initialized ? "long" : view.faucet ? "claim" : "deposit");
  const [size, setSize] = useState(view.initialized ? "0.01" : "10");
  const [quote, setQuote] = useState<PerpQuote | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const lots = BigInt(view.lots);
  const trading = action === "long" || action === "short";
  const atoms = action === "close" ? BigInt(0) : amount(size, trading ? 9 : view.quoteDecimals);
  const choices: PerpAction[] = [];
  if (view.faucet) choices.push("claim");
  choices.push("deposit");
  if (view.oraclePricePerLot !== null) {
    if (!view.openingsPaused && view.initialized && lots >= BigInt(0)) choices.push("long");
    if (!view.openingsPaused && view.initialized && lots <= BigInt(0)) choices.push("short");
    if (lots !== BigInt(0)) choices.push("close");
    if (lots === BigInt(0) && BigInt(view.marginAtoms) > BigInt(0)) choices.push("withdraw");
  }
  const available = !view.delegated && !stale && wallet.canSignAndSendV0 && !busy && !waiting && choices.includes(action)
    && atoms !== null && unsignedAtoms(atoms.toString()) && (action === "close" || atoms > BigInt(0))
    && (!trading || atoms % NATIVE_PERP_LOT_ATOMS === BigInt(0))
    && (action !== "deposit" || atoms <= BigInt(view.walletAtoms)) && (action !== "withdraw" || atoms <= BigInt(view.marginAtoms));

  async function run(sign: boolean) {
    if (!available || atoms === null || lock.current) return;
    if (sign && (!quote || quote.action !== action || quote.amountAtoms !== atoms.toString()
      || (action === "close" && quote.trade?.lots !== (lots < BigInt(0) ? -lots : lots).toString()))) return;
    lock.current = true;
    setBusy(true);
    setMessage(null);
    try {
      if (!sign) {
        setQuote(null);
        setQuote(await getStandalonePerpQuote(baseUrl, { owner, action, amountAtoms: atoms.toString() }));
      } else if (quote) {
        const bytes = await reviewStandalonePerpTransaction(quote);
        if (!mounted.current) return;
        const signature = await wallet.signAndSend(bytes);
        save(historyKey, { signature, blockHeight: quote.lastValidBlockHeight, intent: quote.trade?.intent ?? null });
        setQuote(null);
      }
    } catch (error) {
      setQuote(null);
      setMessage(error instanceof Error ? error.message : "The Devnet action could not be completed.");
    } finally { lock.current = false; setBusy(false); }
  }

  return <div className={styles.predictTicket}>
    <dl className={styles.stats}><div><dt>Wallet test USDC</dt><dd>{shown(view.walletAtoms, view.quoteDecimals)}</dd></div>
      <div><dt>Margin (test USDC)</dt><dd>{shown(view.marginAtoms, view.quoteDecimals)}</dd></div><div><dt>SOL position</dt><dd>{sol(view.lots)}</dd></div></dl>
    {view.delegated ? <p className={styles.notice}>This account is reserved for package trading. Manage the package from Portfolio or use another Devnet wallet for standalone orders.</p> : null}
    {!wallet.canSignAndSendV0 ? <p className={styles.notice}>Select a wallet that supports Solana Devnet transactions.</p> : null}
    {!view.delegated ? <div className={styles.predictControls}>
      <label className={styles.field}>Action <select value={choices.includes(action) ? action : ""} disabled={busy || waiting} onChange={(e) => {
        const next = e.target.value as PerpAction;
        select(next);
        setSize(next === "long" || next === "short" ? "0.01" : next === "withdraw" ? shown(view.marginAtoms, view.quoteDecimals) : "10");
        setQuote(null);
      }}>
        {!choices.includes(action) ? <option value="" disabled>Choose an available action</option> : null}
        {choices.map((entry) => <option value={entry} key={entry}>{LABELS[entry]}</option>)}
      </select></label>
      {choices.includes(action) && action !== "close" ? <label className={styles.field}>Amount ({trading ? "SOL" : "test USDC"})
        <input value={size} inputMode="decimal" maxLength={22} disabled={busy || waiting} onChange={(e) => { setSize(e.target.value); setQuote(null); }} />
      </label> : null}
      <button type="button" onClick={() => void run(false)} disabled={!available}>{busy ? "Working" : "Preview Devnet action"}</button>
    </div> : null}
    {quote ? <div className={styles.predictReview}>
      <strong>{LABELS[quote.action]}</strong>
      {quote.trade ? <dl className={styles.metrics}>
        <div><dt>Size (SOL)</dt><dd>{sol(quote.trade.lots)}</dd></div>
        <div><dt>Estimated price (test USDC per SOL)</dt><dd>{usdPerSol(quote.trade.expectedPricePerLot)}</dd></div>
        <div><dt>{quote.trade.buy ? "Maximum buy price" : "Minimum sell price"} (test USDC per SOL)</dt><dd>{usdPerSol((BigInt(quote.trade.limitTicks) * BigInt(view.tickAtomsPerLot)).toString())}</dd></div>
        <div><dt>Maximum venue fee (test USDC)</dt><dd>{shown(quote.trade.maximumFeeAtoms, view.quoteDecimals)}</dd></div>
        {quote.trade.reduceOnly ? <div><dt>Order</dt><dd>Reduce only</dd></div> : null}
      </dl> : <p>{shown(quote.amountAtoms, view.quoteDecimals)} test USDC</p>}
      <p className={styles.caption}>Wallet approval includes Devnet fees and any account rent.</p>
      <div className={styles.actionRow}><button type="button" disabled={!available || (quote.action === "close" && quote.trade?.lots !== (lots < BigInt(0) ? -lots : lots).toString())}
        onClick={() => void run(true)}>Sign on Devnet</button><button type="button" disabled={busy} onClick={() => setQuote(null)}>Cancel</button></div>
    </div> : null}
    {journal ? <p className={styles.notice} role="status">{status.data?.state === "confirmed" ? "Confirmed on Devnet"
      : status.data?.state === "failed" ? "Transaction reverted" : status.data?.state === "expired" ? "Transaction expired" : "Waiting for Devnet confirmation"}. {" "}
      <a href={`https://explorer.solana.com/tx/${journal.signature}?cluster=devnet`} target="_blank" rel="noreferrer">View transaction</a></p> : null}
    {status.data?.trade ? <dl className={styles.stats}><div><dt>Filled price</dt><dd>{usdPerSol(status.data.trade.fillPricePerLot)}</dd></div>
      <div><dt>Venue fee (test USDC)</dt><dd>{shown(status.data.trade.feeAtoms, view.quoteDecimals)}</dd></div>
      <div><dt>Position after fill (SOL)</dt><dd>{sol(status.data.trade.positionLots)}</dd></div></dl> : null}
    {status.data?.cashChange != null ? <p className={styles.caption}>Wallet test USDC change {shown(status.data.cashChange, view.quoteDecimals)}</p> : null}
    {message ? <p className={styles.notice} role="alert">{message}</p> : null}
  </div>;
}
