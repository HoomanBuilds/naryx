"use client";

import { InstrumentLogo } from "@/features/brand/instrument-logo";
import { EVM_CHAINS } from "@/features/wallet/evm-config";
import { useEvmWallet } from "@/features/wallet/evm-wallet";
import { useWalletModal } from "@/features/wallet/wallet-modal";
import {
  COVER_OUTCOME,
  coverClearsLiquidation,
  REFUND_ROUTER_ABI,
  STOCK_ISSUER_ABI,
  STOCK_PERP_ABI,
  STOCK_POSITION_STATUS,
  STOCK_RELAY_ABI,
  STOCK_SIDE,
  STOCK_TOKEN_ABI,
  STOCK_VAULT_ABI,
  STOCK_VAULT_REGISTRY_ABI,
  stockSymbol,
  TEST_USDC_ABI,
  TOUCH_COVER_ABI,
  type CoverPosition,
  type StockDeployment,
} from "@naryx/sdk";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { BaseError, ContractFunctionRevertedError, encodeFunctionData, formatUnits, getAddress, hexToString, parseUnits, type Abi, type Address, type Hex } from "viem";
import { usePublicClient } from "wagmi";
import { useTerminal } from "../shell/terminal-context";
import pageStyles from "./pages.module.css";
import styles from "./market-workspace.module.css";

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const AMOUNT = /^(?:0|[1-9]\d{0,9})(?:\.\d{1,6})?$/;
const TOKEN_AMOUNT = /^(?:0|[1-9]\d{0,9})(?:\.\d{1,18})?$/;
const LEVERAGE = /^[1-9]\d{0,2}(?:\.\d{1,2})?$/;
const SLIPPAGE_BPS = BigInt(100);
const FAUCET_ATOMS = BigInt(1_000_000_000);
const HORIZONS = [["1h", 3_600], ["4h", 14_400], ["24h", 86_400]] as const;
const ZERO = BigInt(0);
const BPS = BigInt(10_000);

function deploymentFromEnv(): StockDeployment | null {
  const raw = process.env.NEXT_PUBLIC_NARYX_STOCKS_DEPLOYMENT;
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    const fields = { usdc: "usdc", relay: "priceRelay", issuer: "stockIssuer", perp: "isolatedPerp", cover: "touchCover", router: "refundRouter" } as const;
    const keys = Object.keys(fields) as (keyof typeof fields)[];
    if (keys.some((key) => typeof value[fields[key]] !== "string" || !ADDRESS.test(value[fields[key]] as string))) return null;
    if (value.chainId !== EVM_CHAINS.stocks.id || typeof value.tokens !== "object" || value.tokens === null) return null;
    const tickers = Object.keys(value.tokens).filter((ticker) => /^[A-Z0-9]{1,31}$/.test(ticker)).sort();
    if (tickers.length === 0) return null;
    const addresses = Object.fromEntries(keys.map((key) => [key, getAddress(value[fields[key]] as string)])) as Record<keyof typeof fields, Address>;
    const registry = typeof value.vaultRegistry === "string" && ADDRESS.test(value.vaultRegistry) ? getAddress(value.vaultRegistry) : undefined;
    return { chainId: EVM_CHAINS.stocks.id, tickers, ...addresses, ...(registry ? { vaultRegistry: registry } : {}) };
  } catch {
    return null;
  }
}

const DEPLOYMENT = deploymentFromEnv();

const usd = (atoms: bigint) => atoms > ZERO && atoms < BigInt(10_000) ? "<$0.01" : `$${Number(formatUnits(atoms, 6)).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
const price = (e8: bigint) => Number(formatUnits(e8, 8)).toLocaleString(undefined, { maximumFractionDigits: 4 });

type CoverQuoteResponse = {
  quote: { buyer: Address; symbol: Hex; startHour: string; endHour: string; direction: number; levelE8: string; payoutAtoms: string;
    premiumAtoms: string; expiry: string; nonce: string };
  signature: Hex;
};

function onchainQuote(response: CoverQuoteResponse) {
  const q = response.quote;
  return { buyer: getAddress(q.buyer), symbol: q.symbol, startHour: BigInt(q.startHour), endHour: BigInt(q.endHour), direction: q.direction,
    levelE8: BigInt(q.levelE8), payoutAtoms: BigInt(q.payoutAtoms), premiumAtoms: BigInt(q.premiumAtoms), expiry: BigInt(q.expiry), nonce: BigInt(q.nonce) };
}

/** The closest level to liquidation that the contract will accept as covering it. */
function explain(cause: unknown, label: string): string {
  if (cause instanceof BaseError) {
    const revert = cause.walk((error) => error instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError) {
      return revert.data?.errorName ? `${label} was refused by the contract (${revert.data.errorName}).` : `${label} was refused by the contract.`;
    }
    return cause.shortMessage;
  }
  return cause instanceof Error ? cause.message.split("\n")[0]! : `${label} failed.`;
}

function provenLevel(position: CoverPosition, liquidationE8: bigint): bigint | null {
  const step = position.direction === "up" ? BigInt(1) : -BigInt(1);
  for (let offset = ZERO; offset < BigInt(64); offset += BigInt(1)) {
    const level = liquidationE8 + step * offset;
    if (level > ZERO && coverClearsLiquidation(position, level)) return level;
  }
  return null;
}

export function StockDesk() {
  const wallet = useEvmWallet();
  const modal = useWalletModal();
  if (!DEPLOYMENT) {
    return <section className={styles.panel} aria-labelledby="stock-desk-title">
      <div className={styles.panelHead}><h2 id="stock-desk-title">Stock desk</h2><span>{EVM_CHAINS.stocks.name}</span></div>
      <p className={styles.notice}>The stock desk contracts are not deployed on {EVM_CHAINS.stocks.name} yet, so trading is unavailable here.</p>
    </section>;
  }
  return <section className={styles.panel} aria-labelledby="stock-desk-title">
    <div className={styles.panelHead}><h2 id="stock-desk-title">Stock desk</h2><span>Test stocks, isolated perps and refund cover / {EVM_CHAINS.stocks.name}</span></div>
    {!wallet.account ? <div className={styles.actionRow}><button type="button" onClick={() => modal.open("evm")}>Connect EVM wallet</button></div>
      : !wallet.onChain("stocks") ? <div className={styles.actionRow}>
        <button type="button" disabled={wallet.switching} onClick={() => void wallet.switchNetwork("stocks")}>Switch to {EVM_CHAINS.stocks.name}</button></div>
        : <DeskBody key={wallet.account} deployment={DEPLOYMENT} account={wallet.account} />}
    {wallet.error ? <p className={styles.notice}>{wallet.error}</p> : null}
  </section>;
}

function DeskBody({ deployment, account }: { deployment: StockDeployment; account: Address }) {
  const wallet = useEvmWallet();
  const client = usePublicClient({ chainId: EVM_CHAINS.stocks.id });
  const queryClient = useQueryClient();
  const { publicApiBaseUrl } = useTerminal();
  const [ticker, setTicker] = useState(deployment.tickers[0]!);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const symbol = stockSymbol(ticker);

  const state = useQuery({
    queryKey: ["stock-desk", deployment.chainId, account, ticker], enabled: client !== undefined, refetchInterval: 10_000, retry: false,
    queryFn: async () => {
      if (!client) throw new Error("No client");
      const read = <T,>(address: Address, abi: Abi, functionName: string, args: readonly unknown[] = []) =>
        client.readContract({ address, abi, functionName, args }) as Promise<T>;
      const [[markE8, publishTime], usdcBalance, token, market, spread, block] = await Promise.all([
        read<readonly [bigint, bigint]>(deployment.relay, STOCK_RELAY_ABI, "peek", [symbol]),
        read<bigint>(deployment.usdc, TEST_USDC_ABI, "balanceOf", [account]),
        read<Address>(deployment.issuer, STOCK_ISSUER_ABI, "tokenOf", [symbol]),
        read<{ config: { maxLeverageBps: number; maintenanceBps: number; takerFeeBps: number; maxPriceAgeSeconds: number; paused: boolean }; listed: boolean }>(
          deployment.perp, STOCK_PERP_ABI, "getMarket", [symbol]),
        read<bigint>(deployment.issuer, STOCK_ISSUER_ABI, "currentSpreadBps", [symbol]),
        client.getBlock(),
      ]);
      const tokenBalance = await read<bigint>(token, STOCK_TOKEN_ABI, "balanceOf", [account]);
      const count = await read<bigint>(deployment.perp, STOCK_PERP_ABI, "positionCount", [account]);
      const ids = count === ZERO ? [] : await read<readonly bigint[]>(deployment.perp, STOCK_PERP_ABI, "positionsOf",
        [account, count > BigInt(20) ? count - BigInt(20) : ZERO, BigInt(20)]);
      const positions = await Promise.all(ids.map(async (id) => {
        const position = await read<{ symbol: Hex; side: number; status: number; margin: bigint; notional: bigint; entryPriceE8: bigint;
          maintenanceBps: number; payout: bigint }>(deployment.perp, STOCK_PERP_ABI, "getPosition", [id]);
        const [peek] = await read<readonly [bigint, bigint]>(deployment.relay, STOCK_RELAY_ABI, "peek", [position.symbol]);
        const open = position.status === 1;
        const [value, liquidation, liquidatable, covers] = await Promise.all([
          open && peek > ZERO ? read<bigint>(deployment.perp, STOCK_PERP_ABI, "payoutAt", [id, peek]) : Promise.resolve(position.payout),
          read<bigint>(deployment.perp, STOCK_PERP_ABI, "liquidationPrice", [id]),
          open && peek > ZERO ? read<boolean>(deployment.perp, STOCK_PERP_ABI, "isLiquidatable", [id, peek]) : Promise.resolve(false),
          read<readonly bigint[]>(deployment.router, REFUND_ROUTER_ABI, "coversOfPosition", [id]),
        ]);
        return { id, ...position, ticker: hexToString(position.symbol, { size: 32 }), value, liquidation, liquidatable, covers };
      }));
      const coverCount = await read<bigint>(deployment.cover, TOUCH_COVER_ABI, "coverCount", [account]);
      const coverIds = coverCount === ZERO ? [] : await read<readonly bigint[]>(deployment.cover, TOUCH_COVER_ABI, "coversOf",
        [account, coverCount > BigInt(20) ? coverCount - BigInt(20) : ZERO, BigInt(20)]);
      const grace = await read<number>(deployment.cover, TOUCH_COVER_ABI, "resolutionGraceSeconds");
      const covers = await Promise.all(coverIds.map(async (id) => {
        const cover = await read<{ windowId: Hex; payoutAtoms: bigint; premiumAtoms: bigint; claimed: boolean }>(deployment.cover, TOUCH_COVER_ABI, "getCover", [id]);
        const window = await read<{ symbol: Hex; startHour: bigint; endHour: bigint; direction: number; levelE8: bigint; outcome: number }>(
          deployment.cover, TOUCH_COVER_ABI, "getWindow", [cover.windowId]);
        const claimable = window.outcome === 0 ? ZERO : await read<bigint>(deployment.cover, TOUCH_COVER_ABI, "claimable", [id]);
        return { id, ...cover, window, claimable, ticker: hexToString(window.symbol, { size: 32 }) };
      }));
      return { markE8, publishTime, usdcBalance, token, tokenBalance, market, spread, now: block.timestamp, positions: positions.reverse(),
        covers: covers.reverse(), grace: BigInt(grace) };
    },
  });

  async function send(label: string, to: Address, abi: Abi, functionName: string, args: readonly unknown[]) {
    if (!client) throw new Error("Chain reads are unavailable.");
    const data = encodeFunctionData({ abi, functionName, args });
    await client.call({ account, to, data });
    setBusy(label);
    const hash = await wallet.sendTransaction("stocks", { to, data, value: "0" });
    if (!await wallet.waitForReceipt("stocks", hash)) throw new Error(`${label} failed on chain.`);
  }

  async function ensureAllowance(token: Address, spender: Address, amount: bigint) {
    if (!client) throw new Error("Chain reads are unavailable.");
    const current = await client.readContract({ address: token, abi: STOCK_TOKEN_ABI, functionName: "allowance", args: [account, spender] });
    if (current < amount) await send("Approval", token, STOCK_TOKEN_ABI, "approve", [spender, amount]);
  }

  async function run(label: string, action: () => Promise<string>) {
    if (busy) return;
    setMessage(null);
    setBusy(label);
    try {
      setMessage(await action());
    } catch (cause) {
      setMessage(explain(cause, label));
    } finally {
      setBusy(null);
      await queryClient.invalidateQueries({ queryKey: ["stock-desk", deployment.chainId, account] });
    }
  }

  async function fetchQuote(params: Record<string, string>): Promise<CoverQuoteResponse> {
    if (!publicApiBaseUrl) throw new Error("The cover quoter is not configured.");
    const response = await fetch(`${publicApiBaseUrl.replace(/\/$/, "")}/v1/stocks/cover-quote?${new URLSearchParams(params)}`, { cache: "no-store" });
    const body = await response.json().catch(() => null) as (CoverQuoteResponse & { error?: { message?: string } }) | null;
    if (!response.ok || !body?.signature) throw new Error(body?.error?.message ?? "The cover quoter could not price this cover.");
    return body;
  }

  const data = state.data;
  const age = data && data.publishTime > ZERO ? Number(data.now - data.publishTime) : null;
  const fresh = data !== undefined && age !== null && age <= data.market.config.maxPriceAgeSeconds;
  const halted = busy !== null || !fresh || (data?.market.config.paused ?? true);

  return <>
    <div className={styles.catalogueTools}>
      <label className={styles.field}>Instrument <select value={ticker} onChange={(event) => setTicker(event.target.value)}>
        {deployment.tickers.map((entry) => <option key={entry} value={entry}>{entry}</option>)}
      </select></label>
      <div className={styles.actionRow}>
        <button type="button" disabled={busy !== null} onClick={() => void run("Faucet", async () => {
          await send("Minting test USDC", deployment.usdc, TEST_USDC_ABI, "mint", [account, FAUCET_ATOMS]);
          return `Minted ${usd(FAUCET_ATOMS)} test USDC.`;
        })}>Mint 1,000 test USDC</button>
      </div>
    </div>
    {data ? <dl className={styles.stats}>
      <div><dt>Instrument</dt><dd className={styles.instrument}><InstrumentLogo symbol={ticker} url={null} size={18} /> {ticker}</dd></div>
      <div><dt>Relay mark</dt><dd>{data.markE8 > ZERO ? price(data.markE8) : "No price"}</dd></div>
      <div><dt>Price age</dt><dd>{age === null ? "-" : `${age}s`}</dd></div>
      <div><dt>Spot spread</dt><dd>{Number(data.spread) / 100}%</dd></div>
      <div><dt>Max leverage</dt><dd>{data.market.listed ? `${data.market.config.maxLeverageBps / 10_000}x` : "Not listed"}</dd></div>
      <div><dt>Test USDC</dt><dd>{usd(data.usdcBalance)}</dd></div>
      <div><dt>{ticker}t held</dt><dd>{Number(formatUnits(data.tokenBalance, 18)).toLocaleString(undefined, { maximumFractionDigits: 6 })}</dd></div>
    </dl> : state.error ? <p className={styles.notice}>Could not read the stock contracts on {EVM_CHAINS.stocks.name}.</p> : <p className={styles.notice}>Reading the stock contracts</p>}
    {data && !fresh ? <p className={styles.notice} role="alert">Trading in {ticker} is paused until the relay posts a fresh price
      ({age === null ? "no price yet" : `last price ${age}s old, limit ${data.market.config.maxPriceAgeSeconds}s`}).</p> : null}
    {data?.market.config.paused ? <p className={styles.notice} role="alert">The {ticker} perpetual market is paused.</p> : null}
    {data ? <div className={styles.marketContext}>
      <SpotTicket key={`spot:${ticker}`} ticker={ticker} usdc={data.usdcBalance} tokens={data.tokenBalance} busy={halted} onTrade={(side, amount) => void run("Spot trade", async () => {
        if (!client) throw new Error("Chain reads are unavailable.");
        if (side === "buy") {
          const [out] = await client.readContract({ address: deployment.issuer, abi: STOCK_ISSUER_ABI, functionName: "quoteBuy", args: [symbol, amount] });
          await ensureAllowance(deployment.usdc, deployment.issuer, amount);
          await send("Buying", deployment.issuer, STOCK_ISSUER_ABI, "buy", [symbol, amount, out * (BPS - SLIPPAGE_BPS) / BPS, account]);
          return `Bought about ${Number(formatUnits(out, 18)).toFixed(6)} ${ticker}t for ${usd(amount)}.`;
        }
        const [out] = await client.readContract({ address: deployment.issuer, abi: STOCK_ISSUER_ABI, functionName: "quoteSell", args: [symbol, amount] });
        await ensureAllowance(data.token, deployment.issuer, amount);
        await send("Selling", deployment.issuer, STOCK_ISSUER_ABI, "sell", [symbol, amount, out * (BPS - SLIPPAGE_BPS) / BPS, account]);
        return `Sold for about ${usd(out)}.`;
      })} />
      <PerpTicket key={`perp:${ticker}`} ticker={ticker} usdc={data.usdcBalance} markE8={data.markE8} maintenanceBps={data.market.config.maintenanceBps}
        maxLeverageBps={data.market.config.maxLeverageBps} busy={halted}
        onOpen={(side, margin, leverageBps, refund, horizon) => void run("Open position", async () => {
          if (!client) throw new Error("Chain reads are unavailable.");
          const fee = await client.readContract({ address: deployment.perp, abi: STOCK_PERP_ABI, functionName: "openFee", args: [symbol, margin, leverageBps] });
          if (!refund) {
            await ensureAllowance(deployment.usdc, deployment.perp, margin + fee);
            await send("Opening", deployment.perp, STOCK_PERP_ABI, "open", [symbol, STOCK_SIDE[side], margin, leverageBps, account, account]);
            return `Opened a ${side} ${ticker} position with ${usd(margin)} margin.`;
          }
          const notional = margin * leverageBps / BPS;
          const liquidation = await client.readContract({ address: deployment.perp, abi: STOCK_PERP_ABI, functionName: "liquidationPriceAt",
            args: [margin, notional, data.markE8, BigInt(data.market.config.maintenanceBps), STOCK_SIDE[side]] });
          const level = provenLevel({ direction: side === "long" ? "up" : "down", marginAtoms: margin, notionalAtoms: notional,
            entryPriceE8: data.markE8, maintenanceBps: BigInt(data.market.config.maintenanceBps) }, liquidation);
          if (level === null) throw new Error("No cover level provably covers this liquidation.");
          const signed = await fetchQuote({ buyer: account, ticker, direction: side === "long" ? "down" : "up", levelE8: level.toString(),
            payoutAtoms: margin.toString(), horizonSeconds: String(horizon) });
          const quote = onchainQuote(signed);
          const maxLoss = margin + fee + quote.premiumAtoms;
          await ensureAllowance(deployment.usdc, deployment.router, maxLoss);
          await send("Opening with refund cover", deployment.router, REFUND_ROUTER_ABI, "openRefunded",
            [symbol, STOCK_SIDE[side], margin, leverageBps, quote, signed.signature, maxLoss]);
          return `Opened a ${side} ${ticker} position with refund cover: premium ${usd(quote.premiumAtoms)}, margin refunded if ${ticker} touches ${price(level)}.`;
        })} />
    </div> : null}
    {busy ? <p className={styles.notice}>{busy}: confirm in your wallet</p> : null}
    {message ? <p className={styles.notice} role="status">{message}</p> : null}
    {data && data.positions.length ? <div className={pageStyles.scroll}><table className={pageStyles.table}>
      <caption className={styles.caption}>Your isolated positions</caption>
      <thead><tr><th>ID</th><th>Instrument</th><th>Side</th><th className={pageStyles.num}>Margin</th><th className={pageStyles.num}>Leverage</th>
        <th className={pageStyles.num}>Entry</th><th className={pageStyles.num}>Liquidation</th><th className={pageStyles.num}>Value</th><th>Status</th><th>Cover</th><th aria-label="Actions" /></tr></thead>
      <tbody>{data.positions.map((position) => {
        const open = position.status === 1;
        const pnl = position.value - position.margin;
        return <tr key={position.id.toString()}>
          <td className={pageStyles.mono}>{position.id.toString()}</td><td>{position.ticker}</td><td>{position.side === 0 ? "Long" : "Short"}</td>
          <td className={pageStyles.num}>{usd(position.margin)}</td><td className={pageStyles.num}>{(Number(position.notional * BigInt(100) / position.margin) / 100).toFixed(2)}x</td>
          <td className={pageStyles.num}>{price(position.entryPriceE8)}</td><td className={pageStyles.num}>{price(position.liquidation)}</td>
          <td className={`${pageStyles.num} ${pnl >= ZERO ? styles.up : styles.down}`}>{usd(position.value)}</td>
          <td>{position.liquidatable ? "Liquidatable" : STOCK_POSITION_STATUS[position.status]}</td>
          <td>{position.covers.length ? `#${position.covers.join(", #")}` : "None"}</td>
          <td><span className={styles.venueLinks}>
            {open ? <button type="button" disabled={busy !== null} onClick={() => void run("Close", async () => {
              await send("Closing", deployment.perp, STOCK_PERP_ABI, "close", [position.id]);
              return `Closed position ${position.id}.`;
            })}>Close</button> : null}
            {open && position.liquidatable ? <button type="button" disabled={busy !== null} onClick={() => void run("Liquidate", async () => {
              await send("Liquidating", deployment.perp, STOCK_PERP_ABI, "liquidate", [position.id]);
              return `Position ${position.id} was liquidated; any refund cover can be claimed after its window resolves.`;
            })}>Liquidate</button> : null}
            {open && !position.liquidatable && position.covers.length === 0 ? <button type="button" disabled={busy !== null} onClick={() => void run("Protect", async () => {
              const direction = position.side === 0 ? "up" : "down";
              const level = provenLevel({ direction, marginAtoms: position.margin, notionalAtoms: position.notional, entryPriceE8: position.entryPriceE8,
                maintenanceBps: BigInt(position.maintenanceBps) }, position.liquidation);
              if (level === null) throw new Error("No cover level provably covers this liquidation.");
              const signed = await fetchQuote({ buyer: account, ticker: position.ticker, direction: position.side === 0 ? "down" : "up",
                levelE8: level.toString(), payoutAtoms: position.margin.toString(), horizonSeconds: "86400" });
              const quote = onchainQuote(signed);
              await ensureAllowance(deployment.usdc, deployment.router, quote.premiumAtoms);
              await send("Protecting", deployment.router, REFUND_ROUTER_ABI, "protectPosition", [position.id, quote, signed.signature]);
              return `Protected position ${position.id} for ${usd(quote.premiumAtoms)}.`;
            })}>Protect</button> : null}
          </span></td>
        </tr>;
      })}</tbody>
    </table></div> : null}
    {data && data.covers.length ? <div className={pageStyles.scroll}><table className={pageStyles.table}>
      <caption className={styles.caption}>Your touch covers</caption>
      <thead><tr><th>ID</th><th>Instrument</th><th>Pays if</th><th>Window (UTC)</th><th className={pageStyles.num}>Payout</th><th className={pageStyles.num}>Premium</th>
        <th>Outcome</th><th aria-label="Actions" /></tr></thead>
      <tbody>{data.covers.map((cover) => {
        const resolvable = cover.window.outcome === 0 && data.now >= cover.window.endHour + data.grace;
        return <tr key={cover.id.toString()}>
          <td className={pageStyles.mono}>{cover.id.toString()}</td><td>{cover.ticker}</td>
          <td>{cover.window.direction === 0 ? "falls to" : "rises to"} {price(cover.window.levelE8)}</td>
          <td>{new Date(Number(cover.window.startHour) * 1000).toISOString().slice(5, 16).replace("T", " ")} to {new Date(Number(cover.window.endHour) * 1000).toISOString().slice(11, 16)}</td>
          <td className={pageStyles.num}>{usd(cover.payoutAtoms)}</td><td className={pageStyles.num}>{usd(cover.premiumAtoms)}</td>
          <td>{cover.claimed ? "Claimed" : COVER_OUTCOME[cover.window.outcome]}</td>
          <td>{resolvable ? <button type="button" disabled={busy !== null} onClick={() => void run("Resolve", async () => {
            await send("Resolving", deployment.cover, TOUCH_COVER_ABI, "resolve", [cover.windowId]);
            return `Resolved the ${cover.ticker} window.`;
          })}>Resolve</button> : !cover.claimed && cover.window.outcome !== 0 ? <button type="button" disabled={busy !== null} onClick={() => void run("Claim", async () => {
            await send("Claiming", deployment.cover, TOUCH_COVER_ABI, "claim", [cover.id]);
            return cover.claimable > ZERO ? `Claimed ${usd(cover.claimable)}.` : "Settled with nothing to pay.";
          })}>{cover.claimable > ZERO ? `Claim ${usd(cover.claimable)}` : "Settle"}</button> : null}</td>
        </tr>;
      })}</tbody>
    </table></div> : null}
    {data && deployment.vaultRegistry ? <EarnPanel key={`earn:${ticker}`} registry={deployment.vaultRegistry} account={account} ticker={ticker} held={data.tokenBalance}
      token={data.token} busy={halted} run={run} send={send} ensureAllowance={ensureAllowance} /> : null}
    <p className={styles.caption}>Test stocks are fully backed by the issuer&apos;s USDC reserve at the relay mark. Isolated perps settle against a liquidity
      pool; refund cover pays back the margin if the price touches a level the contract proves every liquidation must cross first. Testnet only;
      not available to US persons.</p>
  </>;
}

type Send = (label: string, to: Address, abi: Abi, functionName: string, args: readonly unknown[]) => Promise<void>;

function EarnPanel({ registry, account, ticker, held, token, busy, run, send, ensureAllowance }: {
  registry: Address; account: Address; ticker: string; held: bigint; token: Address; busy: boolean;
  run: (label: string, action: () => Promise<string>) => Promise<void>; send: Send;
  ensureAllowance: (token: Address, spender: Address, amount: bigint) => Promise<void>;
}) {
  const client = usePublicClient({ chainId: EVM_CHAINS.stocks.id });
  const [deposit, setDeposit] = useState("1");
  const [withdrawShare, setWithdrawShare] = useState("100");
  const [pledge, setPledge] = useState("50");
  const [side, setSide] = useState<"long" | "short">("long");
  const [leverage, setLeverage] = useState("2");
  const symbol = stockSymbol(ticker);
  const vault = useQuery({
    queryKey: ["stock-desk", EVM_CHAINS.stocks.id, account, "earn", ticker], enabled: client !== undefined, refetchInterval: 15_000, retry: false,
    queryFn: async () => {
      if (!client) throw new Error("No client");
      const address = await client.readContract({ address: registry, abi: STOCK_VAULT_REGISTRY_ABI, functionName: "vaultOf", args: [symbol] });
      if (/^0x0{40}$/i.test(address)) return null;
      const read = <T,>(functionName: string, args: readonly unknown[] = []) =>
        client.readContract({ address, abi: STOCK_VAULT_ABI, functionName, args } as never) as Promise<T>;
      const [nav, shares, pledged, totalShares, claim, ltv] = await Promise.all([
        read<{ tokenValue: bigint; buffer: bigint; locked: bigint; hedgeValue: bigint; loans: bigint; total: bigint }>("navBreakdown"),
        read<bigint>("sharesOf", [account]), read<bigint>("pledgedOf", [account]), read<bigint>("totalShares"),
        read<bigint>("claimOf", [account]), read<bigint>("ltvBps"),
      ]);
      const logs = await client.getContractEvents({ address, abi: STOCK_VAULT_ABI, eventName: "MarginOpened", args: { borrower: account }, fromBlock: ZERO });
      const loans = await Promise.all(logs.slice(-10).map(async (log) => {
        const loanId = log.args.loanId as bigint;
        return { loanId, ...await read<{ positionId: bigint; pledgedShares: bigint; principal: bigint; open: boolean }>("getLoan", [loanId]) };
      }));
      return { address, nav, shares, pledged, totalShares, claim, ltv, loans: loans.reverse() };
    },
  });
  const data = vault.data;
  if (vault.isLoading) return <p className={styles.notice}>Reading the {ticker} earn vault</p>;
  if (vault.error) return <p className={styles.notice}>The {ticker} earn vault cannot be valued right now; it needs a fresh relay price.</p>;
  if (!data) return <p className={styles.notice}>No earn vault is listed for {ticker}.</p>;
  const free = data.shares - data.pledged;
  const sharesFromPercent = (text: string) => /^(?:100|[1-9]?\d)(?:\.\d{1,2})?$/.test(text) ? free * BigInt(Math.round(Number(text) * 100)) / BPS : ZERO;
  const depositAtoms = TOKEN_AMOUNT.test(deposit) ? parseUnits(deposit, 18) : ZERO;
  const leverageBps = LEVERAGE.test(leverage) ? BigInt(Math.round(Number(leverage) * 100)) * BigInt(100) : ZERO;
  return <div className={styles.detailMain}>
    <h3 className={styles.railTitle}>{ticker} earn vault</h3>
    <dl className={styles.stats}>
      <div><dt>Vault value</dt><dd>{usd(data.nav.total)}</dd></div>
      <div><dt>Stock held</dt><dd>{usd(data.nav.tokenValue)}</dd></div>
      <div><dt>USDC buffer</dt><dd>{usd(data.nav.buffer)}</dd></div>
      <div><dt>Underwriting locked</dt><dd>{usd(data.nav.locked)}</dd></div>
      <div><dt>Hedge value</dt><dd>{usd(data.nav.hedgeValue)}</dd></div>
      <div><dt>Margin loans</dt><dd>{usd(data.nav.loans)}</dd></div>
      <div><dt>Your claim</dt><dd>{usd(data.claim)}</dd></div>
      <div><dt>Your shares (pledged)</dt><dd>{data.shares.toLocaleString()} ({data.pledged.toLocaleString()})</dd></div>
    </dl>
    <div className={styles.catalogueTools}>
      <label className={styles.field}>Deposit ({ticker}t) <input value={deposit} inputMode="decimal" maxLength={30} onChange={(event) => setDeposit(event.target.value)} /></label>
      {depositAtoms > held ? <p className={styles.caption}>You hold {formatUnits(held, 18)} {ticker}t.</p> : null}
      <div className={styles.actionRow}><button type="button" disabled={busy || depositAtoms === ZERO || depositAtoms > held} onClick={() => void run("Deposit", async () => {
        await ensureAllowance(token, data.address, depositAtoms);
        await send("Depositing", data.address, STOCK_VAULT_ABI, "deposit", [depositAtoms, BigInt(1)]);
        return `Deposited ${deposit} ${ticker}t into the earn vault.`;
      })}>Deposit</button></div>
      <label className={styles.field}>Withdraw (% of free shares) <input value={withdrawShare} inputMode="decimal" maxLength={6} onChange={(event) => setWithdrawShare(event.target.value)} /></label>
      <div className={styles.actionRow}><button type="button" disabled={busy || sharesFromPercent(withdrawShare) === ZERO} onClick={() => void run("Withdraw", async () => {
        const shares = sharesFromPercent(withdrawShare);
        const value = data.totalShares === ZERO ? ZERO : data.claim * shares / data.shares;
        await send("Withdrawing", data.address, STOCK_VAULT_ABI, "withdraw", [shares, value * (BPS - SLIPPAGE_BPS) / BPS]);
        return `Withdrew ${shares.toLocaleString()} shares.`;
      })}>Withdraw</button></div>
    </div>
    <div className={styles.catalogueTools}>
      <div className={styles.segments} role="group" aria-label="Trade from earn side">
        <button type="button" aria-pressed={side === "long"} onClick={() => setSide("long")}>Long</button>
        <button type="button" aria-pressed={side === "short"} onClick={() => setSide("short")}>Short</button>
      </div>
      <label className={styles.field}>Pledge (% of free shares) <input value={pledge} inputMode="decimal" maxLength={6} onChange={(event) => setPledge(event.target.value)} /></label>
      <label className={styles.field}>Leverage <input value={leverage} inputMode="decimal" maxLength={6} onChange={(event) => setLeverage(event.target.value)} /></label>
      <div className={styles.actionRow}><button type="button" disabled={busy || sharesFromPercent(pledge) === ZERO || leverageBps < BPS} onClick={() => void run("Trade from earn", async () => {
        await send("Opening from earn", data.address, STOCK_VAULT_ABI, "marginOpen", [sharesFromPercent(pledge), STOCK_SIDE[side], leverageBps]);
        return `Opened a ${side} ${ticker} position on margin borrowed against your vault shares (up to ${Number(data.ltv) / 100}% of their value).`;
      })}>Trade from earn</button></div>
    </div>
    {data.loans.length ? <div className={pageStyles.scroll}><table className={pageStyles.table}>
      <caption className={styles.caption}>Your margin loans</caption>
      <thead><tr><th>Loan</th><th>Position</th><th className={pageStyles.num}>Pledged shares</th><th className={pageStyles.num}>Borrowed</th><th>Status</th><th aria-label="Actions" /></tr></thead>
      <tbody>{data.loans.map((loan) => <tr key={loan.loanId.toString()}>
        <td className={pageStyles.mono}>{loan.loanId.toString()}</td><td className={pageStyles.mono}>{loan.positionId.toString()}</td>
        <td className={pageStyles.num}>{loan.pledgedShares.toLocaleString()}</td><td className={pageStyles.num}>{usd(loan.principal)}</td>
        <td>{loan.open ? "Open" : "Settled"}</td>
        <td>{loan.open ? <span className={styles.venueLinks}>
          <button type="button" disabled={busy} onClick={() => void run("Close loan", async () => {
            await send("Closing", data.address, STOCK_VAULT_ABI, "marginClose", [loan.loanId]);
            return `Closed loan ${loan.loanId}; profit beyond the loan was paid to you.`;
          })}>Close</button>
          <button type="button" disabled={busy} onClick={() => void run("Settle loan", async () => {
            await send("Settling", data.address, STOCK_VAULT_ABI, "marginSettle", [loan.loanId]);
            return `Settled loan ${loan.loanId}.`;
          })}>Settle after liquidation</button>
        </span> : null}</td>
      </tr>)}</tbody>
    </table></div> : null}
  </div>;
}

function SpotTicket({ ticker, usdc, tokens, busy, onTrade }: { ticker: string; usdc: bigint; tokens: bigint; busy: boolean; onTrade: (side: "buy" | "sell", amount: bigint) => void }) {
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [amount, setAmount] = useState("100");
  const valid = side === "buy" ? AMOUNT.test(amount) : TOKEN_AMOUNT.test(amount);
  const atoms = valid ? parseUnits(amount, side === "buy" ? 6 : 18) : ZERO;
  return <div className={styles.detailMain}>
    <h3 className={styles.railTitle}>Spot {ticker}t</h3>
    <div className={styles.segments} role="group" aria-label="Spot side">
      <button type="button" aria-pressed={side === "buy"} onClick={() => setSide("buy")}>Buy</button>
      <button type="button" aria-pressed={side === "sell"} onClick={() => setSide("sell")}>Sell</button>
    </div>
    <label className={styles.field}>{side === "buy" ? "Spend (USDC)" : `Sell (${ticker}t)`}
      <input value={amount} inputMode="decimal" maxLength={30} onChange={(event) => setAmount(event.target.value)} /></label>
    {atoms > (side === "buy" ? usdc : tokens) ? <p className={styles.caption}>Exceeds your balance of {side === "buy" ? usd(usdc) : `${formatUnits(tokens, 18)} ${ticker}t`}.</p> : null}
    <div className={styles.actionRow}><button type="button" disabled={busy || atoms === ZERO || atoms > (side === "buy" ? usdc : tokens)} onClick={() => onTrade(side, atoms)}>{side === "buy" ? "Buy" : "Sell"} {ticker}t</button></div>
  </div>;
}

function PerpTicket({ ticker, usdc, markE8, maintenanceBps, maxLeverageBps, busy, onOpen }: {
  ticker: string; usdc: bigint; markE8: bigint; maintenanceBps: number; maxLeverageBps: number; busy: boolean;
  onOpen: (side: "long" | "short", margin: bigint, leverageBps: bigint, refund: boolean, horizon: number) => void;
}) {
  const [side, setSide] = useState<"long" | "short">("long");
  const [margin, setMargin] = useState("100");
  const [leverage, setLeverage] = useState("5");
  const [refund, setRefund] = useState(true);
  const [horizon, setHorizon] = useState<number>(86_400);
  const leverageBps = LEVERAGE.test(leverage) ? BigInt(Math.round(Number(leverage) * 100)) * BigInt(100) : ZERO;
  const marginAtoms = AMOUNT.test(margin) ? parseUnits(margin, 6) : ZERO;
  const valid = marginAtoms > ZERO && leverageBps >= BPS && leverageBps <= BigInt(maxLeverageBps) && markE8 > ZERO;
  const notional = marginAtoms * leverageBps / BPS;
  const buffer = marginAtoms - notional * BigInt(maintenanceBps) / BPS;
  const liquidation = valid && notional > ZERO ? (side === "long" ? markE8 - markE8 * buffer / notional : markE8 + markE8 * buffer / notional) : null;
  return <div className={styles.detailMain}>
    <h3 className={styles.railTitle}>Isolated perpetual {ticker}</h3>
    <div className={styles.segments} role="group" aria-label="Perp side">
      <button type="button" aria-pressed={side === "long"} onClick={() => setSide("long")}>Long</button>
      <button type="button" aria-pressed={side === "short"} onClick={() => setSide("short")}>Short</button>
    </div>
    <label className={styles.field}>Margin (USDC) <input value={margin} inputMode="decimal" maxLength={17} onChange={(event) => setMargin(event.target.value)} /></label>
    <label className={styles.field}>Leverage (1x to {maxLeverageBps / 10_000}x) <input value={leverage} inputMode="decimal" maxLength={6} onChange={(event) => setLeverage(event.target.value)} /></label>
    <label className={styles.checkbox}><input type="checkbox" checked={refund} onChange={(event) => setRefund(event.target.checked)} />Refund margin if liquidated</label>
    {refund ? <div className={styles.segments} role="group" aria-label="Cover window">
      {HORIZONS.map(([label, seconds]) => <button key={label} type="button" aria-pressed={horizon === seconds} onClick={() => setHorizon(seconds)}>{label}</button>)}
    </div> : null}
    <p className={styles.caption}>Notional {valid ? usd(notional) : "-"}. Estimated liquidation {liquidation !== null && liquidation > ZERO ? price(liquidation) : "-"}.</p>
    {marginAtoms > usdc ? <p className={styles.caption}>Margin exceeds your balance of {usd(usdc)}.</p> : null}
    <div className={styles.actionRow}><button type="button" disabled={busy || !valid || marginAtoms > usdc} onClick={() => onOpen(side, marginAtoms, leverageBps, refund, horizon)}>
      {refund ? "Open with refund cover" : `Open ${side}`}</button></div>
  </div>;
}
