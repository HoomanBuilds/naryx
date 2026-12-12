"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useSolanaWallet } from "@/features/wallet/solana-wallet";
import { useWalletModal } from "@/features/wallet/wallet-modal";
import { getLiquidityQuote, getOutcomeQuote, reviewLiquidityTransaction, reviewOutcomeTransaction,
  type LiquidityAction, type LiquidityQuote, type OutcomeAction, type OutcomeQuote } from "./predict-wallet-flow";
import { useMarketWorkspace } from "./use-market-workspace";
import { useClientClock } from "../transaction-status";
import styles from "./market-workspace.module.css";

type Market = { address: string; authority: string; title: string; rules: string; closeAtMs: number; outcome: string | null;
  referenceEventId: string | null; referenceMarketId?: string | null };
type Protection = { side: "yes" | "no"; loss: string };
type Position = { collateralMicros: string; yesMicros: string; noMicros: string; outcome: string | null; liquidityShares?: string };
type Submission = { signature: string; lastValidBlockHeight: number; purpose?: "liquidity" };
type Confirmation = { state: "pending" | "expired" | "failed" | "confirmed"; feeLamports: number | null;
  collateralChangeMicros?: string | null; yesChangeMicros?: string | null; noChangeMicros?: string | null };

const STORAGE_EVENT = "naryx-predict-submission";
const pendingInMemory = new Map<string, string>();
const ACTION_TEXT: Record<OutcomeAction, string> = { buyYes: "Buy YES", buyNo: "Buy NO", sellYes: "Sell YES", sellNo: "Sell NO", claim: "Claim payout" };
const LIQUIDITY_TEXT: Record<LiquidityAction, string> = { deposit: "Supply liquidity", withdraw: "Withdraw all shares",
  claimResiduals: "Collect accrued tokens", redeemPair: "Redeem YES + NO pairs" };

function subscribe(listener: () => void) {
  window.addEventListener(STORAGE_EVENT, listener);
  window.addEventListener("storage", listener);
  return () => { window.removeEventListener(STORAGE_EVENT, listener); window.removeEventListener("storage", listener); };
}

function readJournal(key: string): string | null {
  try { return window.localStorage.getItem(key) ?? pendingInMemory.get(key) ?? null; }
  catch { return pendingInMemory.get(key) ?? null; }
}

function writeJournal(key: string, submission: Submission) {
  const encoded = JSON.stringify(submission);
  pendingInMemory.set(key, encoded);
  try { window.localStorage.setItem(key, encoded); } catch { /* Keep the submitted signature in memory. */ }
  window.dispatchEvent(new Event(STORAGE_EVENT));
}

function parseJournal(raw: string | null): Submission | null {
  try {
    const entry = JSON.parse(raw ?? "null") as Submission | null;
    return entry && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(entry.signature) && Number.isSafeInteger(entry.lastValidBlockHeight)
      && entry.lastValidBlockHeight > 0 ? entry : null;
  } catch { return null; }
}

function amountMicros(input: string) {
  if (!/^(?:0|[1-9]\d{0,2})(?:\.\d{1,6})?$/.test(input)) return null;
  const [whole, fraction = ""] = input.split(".");
  const atoms = BigInt(whole!) * BigInt(1_000_000) + BigInt(fraction.padEnd(6, "0"));
  return atoms >= BigInt(1_000) && atoms <= BigInt(100_000_000) ? atoms.toString() : null;
}

function amount(value: string | undefined) {
  if (!value || !/^\d{1,20}$/.test(value)) return "Unavailable";
  const digits = value.padStart(7, "0");
  const decimals = digits.slice(-6).replace(/0+$/, "");
  return `${BigInt(digits.slice(0, -6)).toLocaleString()}${decimals ? `.${decimals}` : ""}`;
}

function sharesLabel(raw: string | undefined) {
  if (!raw || !/^\d{1,39}$/.test(raw)) return "Unavailable";
  const shares = BigInt(raw);
  const displayAtoms = (shares * BigInt(1_000_000)) >> BigInt(64);
  return shares > BigInt(0) && displayAtoms === BigInt(0) ? "<0.000001" : amount(displayAtoms.toString());
}

function formattedLoss(atoms: bigint) {
  return atoms < BigInt(0) ? `-${amount((-atoms).toString())}` : amount(atoms.toString());
}

function scenarioLossMicros(input: string) {
  if (!/^\d{1,9}(?:\.\d{1,2})?$/.test(input)) return null;
  const [whole, fraction = ""] = input.split(".");
  return BigInt(whole!) * BigInt(1_000_000) + BigInt(fraction.padEnd(6, "0"));
}

function PredictMarketTicket({ baseUrl, market, owner, protection }: { baseUrl: string; market: Market; owner: string; protection?: Protection }) {
  const wallet = useSolanaWallet();
  const key = `naryx.predict.devnet.${market.address}.${owner}`;
  const read = useCallback(() => readJournal(key), [key]);
  const journal = parseJournal(useSyncExternalStore(subscribe, read, () => null));
  const input = new URLSearchParams({ market: market.address, owner });
  const position = useMarketWorkspace<Position>(baseUrl, `/v1/workspace/predict/position?${input}`, 12_000);
  const confirmPath = journal ? `/v1/workspace/predict/status?${new URLSearchParams({ market: market.address, owner,
    signature: journal.signature, lastValidBlockHeight: String(journal.lastValidBlockHeight) })}` : null;
  const confirmation = useMarketWorkspace<Confirmation>(baseUrl, confirmPath, 5_000);
  const pending = journal !== null && (confirmation.data === null || confirmation.data.state === "pending");
  const [action, setAction] = useState<OutcomeAction>("buyYes");
  const [size, setSize] = useState("5");
  const [quote, setQuote] = useState<OutcomeQuote | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lock = useRef(false);
  const current = useRef(false);
  useEffect(() => { current.current = true; return () => { current.current = false; }; }, []);
  const atoms = action === "claim" ? "0" : amountMicros(size);
  const outcome = position.data?.outcome ?? market.outcome;
  const now = useClientClock();
  const open = outcome === null && now !== null && now < market.closeAtMs;
  const winning = outcome === "yes" ? position.data?.yesMicros : outcome === "no" ? position.data?.noMicros : null;
  const claimable = !!winning && /^[1-9]\d*$/.test(winning);
  const actions: OutcomeAction[] = protection ? open ? [protection.side === "yes" ? "buyYes" : "buyNo"] : []
    : open ? ["buyYes", "buyNo", "sellYes", "sellNo"] : claimable ? ["claim"] : [];
  const selectedAction = actions.includes(action) ? action : actions[0];
  const selectedAtoms = selectedAction === "claim" ? "0" : atoms;
  const usable = !pending && !busy && wallet.canSignAndSendV0 && selectedAction !== undefined && selectedAtoms !== null;
  const modeledLoss = protection ? scenarioLossMicros(protection.loss) : null;

  async function preview() {
    if (!usable || lock.current || selectedAction === undefined || selectedAtoms === null) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    setQuote(null);
    try {
      if (selectedAction !== "claim" && Date.now() >= market.closeAtMs) throw new Error("This market has closed.");
      setQuote(await getOutcomeQuote(baseUrl, { market: market.address, owner, action: selectedAction, amountMicros: selectedAtoms, minOutMicros: null }));
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Quote unavailable"); }
    finally { lock.current = false; setBusy(false); }
  }

  async function approve() {
    if (!usable || lock.current || !quote || quote.action !== selectedAction || quote.inputMicros !== selectedAtoms) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    try {
      if (selectedAction !== "claim" && Date.now() >= market.closeAtMs) throw new Error("This market has closed.");
      if (Date.now() >= quote.expiresAtMs) throw new Error("This quote expired. Request a fresh preview.");
      const prepared = await getOutcomeQuote(baseUrl, { market: market.address, owner, action: quote.action,
        amountMicros: quote.inputMicros, minOutMicros: quote.minOutMicros });
      if (!current.current) return;
      const signature = await wallet.signAndSend(reviewOutcomeTransaction(prepared));
      writeJournal(key, { signature, lastValidBlockHeight: prepared.lastValidBlockHeight });
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Wallet action unavailable"); }
    finally { setQuote(null); lock.current = false; setBusy(false); }
  }

  return <div className={styles.predictTicket}>
    <dl className={styles.stats}><div><dt>Mock USDC</dt><dd>{amount(position.data?.collateralMicros)}</dd></div>
      <div><dt>YES balance</dt><dd>{amount(position.data?.yesMicros)}</dd></div><div><dt>NO balance</dt><dd>{amount(position.data?.noMicros)}</dd></div>
      <div><dt>Market</dt><dd>{open ? "Open" : outcome ? `Resolved ${outcome.toUpperCase()}` : "Awaiting venue resolution"}</dd></div></dl>
    {position.error ? <p className={styles.notice} role="status">Position data is unavailable. Check again before signing.</p> : null}
    {actions.length ? <div className={styles.predictControls}>
      {!protection ? <label className={styles.field}>Action <select value={selectedAction} disabled={busy || pending} onChange={(e) => { setAction(e.target.value as OutcomeAction); setQuote(null); }}>
        {actions.map((choice) => <option value={choice} key={choice}>{ACTION_TEXT[choice]}</option>)}
      </select></label> : null}
      {selectedAction !== "claim" ? <label className={styles.field}>{protection ? "Premium (mock USDC)" : selectedAction?.startsWith("sell") ? "Contracts to sell" : "Mock USDC to spend"}
        <input value={size} inputMode="decimal" maxLength={10} disabled={busy || pending} onChange={(e) => { setSize(e.target.value); setQuote(null); }} />
      </label> : null}
      <button type="button" disabled={!usable || !position.data || !!position.error} onClick={() => void preview()}>{busy ? "Working" : protection ? "Get protection quote" : "Preview Devnet trade"}</button>
    </div> : null}
    {!wallet.canSignAndSendV0 ? <p className={styles.notice}>Select a wallet that can sign Solana Devnet v0 transactions.</p> : null}
    {quote ? <div className={styles.predictReview}>
      <strong>{ACTION_TEXT[quote.action]}</strong>
      <p>Expected output {amount(quote.expectedOutMicros)}. {quote.action === "claim" ? "The venue settles the wallet's full YES and NO balances for this market." : `Minimum output ${amount(quote.minOutMicros)}.`}</p>
      <p>{quote.action === "claim" || quote.action.startsWith("sell") ? "Output in mock USDC." : "Output in outcome contracts."} Wallet approval includes Devnet transaction fees and any token-account rent.</p>
      {protection ? <>
        <p>Spend {amount(quote.inputMicros)} mock USDC. If {protection.side.toUpperCase()} wins, each held contract pays 1 mock USDC. If it loses, payout is zero.</p>
        {modeledLoss !== null ? <dl className={styles.metrics}>
          <div><dt>Modeled loss at minimum fill if the hedge pays</dt><dd>{formattedLoss(modeledLoss + BigInt(quote.inputMicros) - BigInt(quote.minOutMicros))}</dd></div>
          <div><dt>Modeled loss if the hedge misses</dt><dd>{formattedLoss(modeledLoss + BigInt(quote.inputMicros))}</dd></div>
        </dl> : null}
        <p className={styles.caption}>Scenario values use mock dollars at parity and exclude network fees. This trade does not change your underlying position.</p>
      </> : null}
      <div className={styles.actionRow}><button type="button" disabled={!usable || !position.data || !!position.error} onClick={() => void approve()}>Sign on Devnet</button>
        <button type="button" disabled={busy} onClick={() => setQuote(null)}>Cancel</button></div>
    </div> : null}
    {journal && journal.purpose !== "liquidity" ? <p className={styles.notice} role="status">{confirmation.data?.state === "confirmed" ? "Confirmed on Devnet"
      : confirmation.data?.state === "failed" ? "The transaction failed on Devnet"
        : confirmation.data?.state === "expired" ? "Expired before confirmation" : "Waiting for Devnet confirmation"}. {" "}
      <a href={`https://explorer.solana.com/tx/${journal.signature}?cluster=devnet`} target="_blank" rel="noreferrer">View transaction</a>
      {confirmation.data?.feeLamports != null ? ` / Fee ${confirmation.data.feeLamports.toLocaleString()} lamports` : ""}</p> : null}
    {journal?.purpose !== "liquidity" && confirmation.data?.state === "confirmed" ? <dl className={styles.stats}>
      {([["Mock USDC change", confirmation.data.collateralChangeMicros], ["YES change", confirmation.data.yesChangeMicros], ["NO change", confirmation.data.noChangeMicros]] as const).map(([label, delta]) => (
        <div key={label}><dt>{label}</dt><dd>{delta == null ? "Unavailable" : delta.startsWith("-") ? `-${amount(delta.slice(1))}` : amount(delta)}</dd></div>
      ))}
    </dl> : null}
    {protection && journal?.purpose !== "liquidity" && confirmation.data?.state === "confirmed" ? <Link href="/portfolio#prediction-holdings">Manage contracts in Portfolio</Link> : null}
    {error ? <p className={styles.notice} role="alert">{error}</p> : null}
  </div>;
}

function PredictLiquidityTicket({ baseUrl, market, owner, openTrade }: { baseUrl: string; market: Market; owner: string; openTrade: () => void }) {
  const wallet = useSolanaWallet();
  const key = `naryx.predict.devnet.${market.address}.${owner}`;
  const read = useCallback(() => readJournal(key), [key]);
  const journal = parseJournal(useSyncExternalStore(subscribe, read, () => null));
  const params = new URLSearchParams({ market: market.address, owner });
  const position = useMarketWorkspace<Position>(baseUrl, `/v1/workspace/predict/position?${params}`, 12_000);
  const confirmPath = journal ? `/v1/workspace/predict/status?${new URLSearchParams({ ...Object.fromEntries(params),
    signature: journal.signature, lastValidBlockHeight: String(journal.lastValidBlockHeight) })}` : null;
  const confirmation = useMarketWorkspace<Confirmation>(baseUrl, confirmPath, 5_000);
  const pending = journal !== null && (confirmation.data === null || confirmation.data.state === "pending");
  const [choice, setChoice] = useState<LiquidityAction>("deposit");
  const [size, setSize] = useState("5");
  const [quote, setQuote] = useState<LiquidityQuote | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lock = useRef(false);
  const active = useRef(false);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);

  const shareAtoms = position.data?.liquidityShares;
  const hasShares = !!shareAtoms && /^[1-9]\d{0,38}$/.test(shareAtoms);
  const yes = BigInt(position.data?.yesMicros ?? "0");
  const no = BigInt(position.data?.noMicros ?? "0");
  const maximumPair = yes < no ? yes : no;
  const outcome = position.data?.outcome ?? market.outcome;
  const now = useClientClock();
  const open = outcome === null && now !== null && now < market.closeAtMs;
  const actions: LiquidityAction[] = [];
  if (open) actions.push("deposit");
  if (hasShares && outcome === null) actions.push("withdraw");
  if (hasShares) actions.push("claimResiduals");
  if (maximumPair > BigInt(0)) actions.push("redeemPair");
  const selected = actions.includes(choice) ? choice : actions[0];
  const atoms = selected === "deposit" ? amountMicros(size) : selected === "withdraw" ? shareAtoms : selected === "redeemPair" ? maximumPair.toString() : "0";
  const usable = wallet.canSignAndSendV0 && !!position.data && !position.error && !busy && !pending && !!selected && !!atoms;

  async function submit(sign: boolean) {
    if (!usable || !atoms || !selected || lock.current || (sign && (!quote || quote.action !== selected || quote.amountAtoms !== atoms))) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    try {
      if (selected === "deposit" && Date.now() >= market.closeAtMs) throw new Error("This market has closed.");
      if (!sign) {
        setQuote(null);
        setQuote(await getLiquidityQuote(baseUrl, { market: market.address, owner, action: selected, amountAtoms: atoms }));
      } else if (quote) {
        const bytes = await reviewLiquidityTransaction(quote);
        if (!active.current) return;
        const signature = await wallet.signAndSend(bytes);
        writeJournal(key, { signature, lastValidBlockHeight: quote.lastValidBlockHeight, purpose: "liquidity" });
        setQuote(null);
      }
    } catch (cause) {
      setQuote(null);
      setError(cause instanceof Error ? cause.message : "Liquidity action unavailable");
    } finally { lock.current = false; setBusy(false); }
  }

  return <div className={styles.predictTicket}>
    <dl className={styles.stats}>
      <div><dt>Mock USDC</dt><dd>{amount(position.data?.collateralMicros)}</dd></div>
      <div><dt>Pool shares</dt><dd>{sharesLabel(shareAtoms)}</dd></div>
      <div><dt>YES / NO</dt><dd>{amount(position.data?.yesMicros)} / {amount(position.data?.noMicros)}</dd></div>
    </dl>
    {position.loading ? <p className={styles.notice}>Reading your liquidity position.</p> : null}
    {position.error ? <p className={styles.notice}>Your liquidity position is unavailable.</p> : null}
    {position.data && !actions.length ? <p className={styles.notice}>There is no available liquidity action for this wallet and market.</p> : null}
    {selected ? <div className={styles.predictControls}>
      <label className={styles.field}>Action <select value={selected} disabled={busy || pending} onChange={(e) => { setChoice(e.target.value as LiquidityAction); setQuote(null); }}>
        {actions.map((entry) => <option value={entry} key={entry}>{LIQUIDITY_TEXT[entry]}</option>)}
      </select></label>
      {selected === "deposit" ? <label className={styles.field}>Mock USDC <input inputMode="decimal" value={size} maxLength={10}
        onChange={(e) => { setSize(e.target.value); setQuote(null); }} disabled={busy || pending} /></label> : null}
      <button type="button" disabled={!usable} onClick={() => void submit(false)}>{busy ? "Working" : "Preview liquidity action"}</button>
    </div> : null}
    {selected === "withdraw" ? <p className={styles.caption}>Withdrawal burns your reviewed share amount for YES and NO tokens. You can redeem matched pairs for mock USDC.</p> : null}
    {selected === "claimResiduals" ? <p className={styles.caption}>Collect accrued outcome tokens. After resolution, use Trade to claim the winning payout.</p> : null}
    {selected === "redeemPair" ? <p className={styles.caption}>Redeem {amount(maximumPair.toString())} matched pairs at one mock USDC per pair.</p> : null}
    {quote ? <div className={styles.predictReview}>
      <strong>{LIQUIDITY_TEXT[quote.action]}</strong>
      <dl className={styles.metrics}>
        <div><dt>Mock USDC change</dt><dd>{formattedLoss(BigInt(quote.cashChange))}</dd></div>
        <div><dt>YES / NO change</dt><dd>{formattedLoss(BigInt(quote.yesChange))} / {formattedLoss(BigInt(quote.noChange))}</dd></div>
        <div><dt>Pool share change</dt><dd>{quote.shareChange.startsWith("-") ? `-${sharesLabel(quote.shareChange.slice(1))}` : sharesLabel(quote.shareChange)}</dd></div>
      </dl>
      <p>Share and token changes are simulated. Wallet approval includes Devnet transaction fees and any account rent.</p>
      <div className={styles.actionRow}><button type="button" disabled={!usable || quote.amountAtoms !== atoms || quote.action !== selected}
        onClick={() => void submit(true)}>Sign on Devnet</button><button type="button" disabled={busy} onClick={() => setQuote(null)}>Cancel</button></div>
    </div> : null}
    {pending || journal?.purpose === "liquidity" ? <p className={styles.notice} role="status">{confirmation.data?.state === "confirmed" ? "Confirmed on Devnet"
      : confirmation.data?.state === "failed" ? "Transaction failed on Devnet" : confirmation.data?.state === "expired" ? "Expired before confirmation"
        : "Waiting for Devnet confirmation"}. {journal ? <a href={`https://explorer.solana.com/tx/${journal.signature}?cluster=devnet`} target="_blank" rel="noreferrer">View transaction</a> : null}</p> : null}
    {journal?.purpose === "liquidity" && confirmation.data?.state === "confirmed" ? <dl className={styles.stats}>
      {([["Mock USDC change", confirmation.data.collateralChangeMicros], ["YES change", confirmation.data.yesChangeMicros], ["NO change", confirmation.data.noChangeMicros]] as const)
        .map(([label, delta]) => <div key={label}><dt>{label}</dt><dd>{delta == null ? "Unavailable" : formattedLoss(BigInt(delta))}</dd></div>)}
    </dl> : null}
    {outcome === "yes" || outcome === "no" ? <div className={`${styles.actionRow} ${styles.predictControls}`}><button type="button" onClick={openTrade}>Review winning payout</button></div> : null}
    {error ? <p className={styles.notice} role="alert">{error}</p> : null}
  </div>;
}

export function PredictEventProtection({ baseUrl, eventId, marketId, side, loss }: { baseUrl: string | null; eventId: string; marketId: string } & Protection) {
  const markets = useMarketWorkspace<{ markets: Market[] }>(baseUrl, "/v1/workspace/predict/markets", 45_000);
  const owner = useSolanaWallet().selectedAccount?.address;
  const modal = useWalletModal();
  const [selected, select] = useState<string | null>(null);
  const now = useClientClock();
  const linked = (markets.data?.markets ?? []).filter((market) => market.referenceEventId === eventId && market.referenceMarketId === marketId
    && market.outcome === null && now !== null && now < market.closeAtMs);
  const market = selected === null ? linked[0] : linked.find((entry) => entry.address === selected);
  if (!baseUrl || markets.error) return <p className={styles.notice}>Devnet protection quotes are unavailable.</p>;
  if (markets.loading) return <p className={styles.caption}>Looking for an approved Devnet hedge.</p>;
  if (!linked.length) return <p className={styles.notice}>No open PREDICT Devnet market is linked to this exact outcome.</p>;
  return <section className={styles.scenario} aria-label="Devnet protection trade">
    <h3>Buy {side.toUpperCase()} protection on Devnet</h3>
    {linked.length > 1 || !market ? <label className={styles.field}>Payout market <select value={market?.address ?? ""} onChange={(event) => select(event.target.value)}>
      {!market ? <option value="">Choose an open market</option> : null}
      {linked.map((entry) => <option key={entry.address} value={entry.address}>{entry.title}</option>)}
    </select></label> : null}
    {market ? <>
      <details className={styles.rules} open><summary>{market.title}</summary><p>{market.rules}</p>
        <p>Trading closes {new Date(market.closeAtMs).toLocaleString()}. Resolver {market.authority}.</p></details>
      {owner ? <PredictMarketTicket key={`${market.address}:${owner}:${side}`} baseUrl={baseUrl} market={market} owner={owner} protection={{ side, loss }} />
        : <button type="button" onClick={() => modal.open("solana")}>Connect Solana wallet</button>}
    </> : null}
  </section>;
}

export function PredictDevnetTrading({ baseUrl, referenceEventId, initialMarket, initialLiquidity }: { baseUrl: string | null;
  referenceEventId: string | null; initialMarket: string | null; initialLiquidity: boolean }) {
  const markets = useMarketWorkspace<{ markets: Market[] }>(baseUrl, "/v1/workspace/predict/markets", 45_000);
  const wallet = useSolanaWallet();
  const modal = useWalletModal();
  const [selected, select] = useState(initialMarket);
  const [liquidity, setLiquidity] = useState(initialLiquidity);
  const available = markets.data?.markets ?? [];
  const linked = referenceEventId === null ? undefined : available.find((entry) => entry.referenceEventId === referenceEventId);
  const market = selected ? available.find((entry) => entry.address === selected) : linked ?? available[0];
  const owner = wallet.selectedAccount?.address;

  return <section className={styles.panel} id="predict-devnet" aria-labelledby="predict-devnet-title">
    <div className={styles.panelHead}><h2 id="predict-devnet-title">Trade on PREDICT</h2><span>Solana Devnet / Mock USDC</span></div>
    {markets.loading ? <p className={styles.notice}>Reading qualified Devnet markets</p> : null}
    {markets.error || (markets.data && !market) ? <p className={styles.notice}>{selected
      ? "The requested Devnet market is unavailable." : "Qualified PREDICT markets are unavailable."}</p> : null}
    {!market && selected && available.length ? <div className={styles.actionRow}><button type="button" onClick={() => select(null)}>Choose another market</button></div> : null}
    {market && !markets.error ? <>
      {referenceEventId !== null ? <p className={styles.notice}>{market.referenceEventId === referenceEventId
        ? "This Devnet market is linked to the selected event. Review its own settlement rule before signing."
        : "This market is available for standalone trading. It has no reviewed link to the selected event."}</p> : null}
      <div className={styles.predictControls}>
        <label className={styles.field}>Market <select value={market.address} onChange={(e) => select(e.target.value)}>
          {available.map((entry) => <option key={entry.address} value={entry.address}>{entry.title}</option>)}
        </select></label>
        <a href="https://pm-amm-devnet.vercel.app/" target="_blank" rel="noreferrer">PREDICT test USDC faucet</a>
      </div>
      <details className={styles.rules}><summary>Rules and resolution authority</summary><p>{market.rules}</p>
        <p>Trading closes {new Date(market.closeAtMs).toLocaleString()}. Resolver {market.authority}.</p>
        <a href={`https://explorer.solana.com/address/${market.address}?cluster=devnet`} target="_blank" rel="noreferrer">Market account</a>
      </details>
      <div className={`${styles.segments} ${styles.predictControls}`}>
        <button type="button" aria-pressed={!liquidity} onClick={() => setLiquidity(false)}>Trade</button>
        <button type="button" aria-pressed={liquidity} onClick={() => setLiquidity(true)}>Liquidity</button>
      </div>
      {!owner ? <div className={`${styles.actionRow} ${styles.predictControls}`}><button type="button" onClick={() => modal.open("solana")}>Connect Solana wallet</button></div>
        : baseUrl ? liquidity ? <PredictLiquidityTicket baseUrl={baseUrl} market={market} owner={owner} key={`${market.address}:${owner}`} openTrade={() => setLiquidity(false)} />
          : <PredictMarketTicket baseUrl={baseUrl} market={market} owner={owner} key={`${market.address}:${owner}`} /> : null}
    </> : null}
  </section>;
}

export function PredictPositions({ baseUrl }: { baseUrl: string | null }) {
  const owner = useSolanaWallet().selectedAccount?.address ?? null;
  const modal = useWalletModal();
  const now = useClientClock();
  const path = owner ? `/v1/workspace/predict/positions?${new URLSearchParams({ owner })}` : null;
  const { data, error, loading } = useMarketWorkspace<{ positions: (Market & Omit<Position, "collateralMicros">)[]; unavailableMarkets: number }>(baseUrl, path, 25_000);
  return <section className={styles.panel} aria-labelledby="prediction-holdings">
    <div className={styles.panelHead}><h2 id="prediction-holdings">Prediction positions</h2><Link href="/events?view=trading#predict-devnet">Browse Devnet markets</Link></div>
    {!owner ? <div className={`${styles.actionRow} ${styles.predictControls}`}><button type="button" onClick={() => modal.open("solana")}>Connect Solana wallet</button></div> : null}
    {owner && (error || data?.unavailableMarkets) ? <p className={styles.notice}>Some PREDICT positions could not be read.</p> : null}
    {owner && loading ? <p className={styles.notice}>Reading your Devnet outcome tokens.</p> : null}
    {owner && data && !data.positions.length && !data.unavailableMarkets ? <p className={styles.caption}>No outcome tokens in the approved markets.</p> : null}
    {owner ? data?.positions.map((row) => {
      const claimable = row.outcome === "yes" ? /^[1-9]\d*$/.test(row.yesMicros) : row.outcome === "no" && /^[1-9]\d*$/.test(row.noMicros);
      const open = row.outcome === null && now !== null && now < row.closeAtMs;
      const link = new URLSearchParams({ predict: row.address, ...(row.referenceEventId ? { event: row.referenceEventId } : {}),
        ...(row.referenceMarketId ? { outcome: row.referenceMarketId } : {}) });
      const lp = !!row.liquidityShares && /^[1-9]\d*$/.test(row.liquidityShares);
      const liquidityLink = new URLSearchParams(link);
      liquidityLink.set("predictView", "liquidity");
      return <div key={row.address} className={styles.exposureRow}>
        <strong>{row.title}</strong><span>YES {amount(row.yesMicros)} / NO {amount(row.noMicros)}</span>
        <span>{row.outcome ? `Resolved ${row.outcome.toUpperCase()}` : open ? "Trading open" : "Awaiting resolution"}</span>
        <Link href={`/events?${link}#predict-devnet`}>{claimable ? "Open claim" : open ? "Manage position" : "Review market"}</Link>
        {lp ? <><span>Pool shares {sharesLabel(row.liquidityShares)}</span><Link href={`/events?${liquidityLink}#predict-devnet`}>Manage liquidity</Link></> : null}
      </div>;
    }) : null}
  </section>;
}
