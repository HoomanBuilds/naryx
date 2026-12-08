import { address, getAddressEncoder, getProgramDerivedAddress } from "@solana/addresses";
import { getCompiledTransactionMessageDecoder } from "@solana/transaction-messages";
import { getTransactionDecoder } from "@solana/transactions";

export type OutcomeAction = "buyYes" | "buyNo" | "sellYes" | "sellNo" | "claim";
export type LiquidityAction = "deposit" | "withdraw" | "claimResiduals" | "redeemPair";
export type OutcomeQuote = {
  programId: string;
  collateralMint: string;
  yesMint: string;
  noMint: string;
  market: string;
  owner: string;
  action: OutcomeAction;
  inputMicros: string;
  expectedOutMicros: string;
  minOutMicros: string;
  expiresAtMs: number;
  lastValidBlockHeight: number;
  transaction: string | null;
};

type PredictTransaction = Pick<OutcomeQuote, "programId" | "collateralMint" | "yesMint" | "noMint" | "market" | "owner"
  | "expiresAtMs" | "lastValidBlockHeight" | "transaction">;
export type LiquidityQuote = PredictTransaction & { action: LiquidityAction; amountAtoms: string; cashChange: string;
  yesChange: string; noChange: string; shareChange: string };

const PROGRAM = "GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y";
const COLLATERAL = "3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const ATA = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const BUDGET = "ComputeBudget111111111111111111111111111111";
const DEFAULT_UNITS = 400_000;
const HEAVY_UNITS = 1_400_000;
const SYSTEM = "11111111111111111111111111111111";
const DIRECTIONS = { buyYes: 0, buyNo: 1, sellYes: 2, sellNo: 3 } as const;
const SWAP = [248, 198, 158, 145, 225, 117, 135, 200];
const CLAIM = [161, 215, 24, 59, 14, 236, 242, 221];
const LP_DISCRIMINATORS = {
  deposit: [245, 99, 59, 25, 151, 71, 233, 249], withdraw: [149, 158, 33, 185, 47, 243, 253, 31],
  claimResiduals: [245, 137, 197, 230, 204, 93, 183, 28], redeemPair: [157, 102, 125, 192, 31, 48, 165, 114],
} as const;

export async function getOutcomeQuote(base: string, order: { market: string; owner: string; action: OutcomeAction; amountMicros: string; minOutMicros: string | null }) {
  const response = await fetch(`${base.replace(/\/$/, "")}/v1/workspace/predict/prepare`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(order), signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error("The venue could not prepare this trade. Check Devnet balances or refresh the quote.");
  const quote = await response.json() as OutcomeQuote;
  if (quote.programId !== PROGRAM || quote.collateralMint !== COLLATERAL || quote.market !== order.market
    || quote.owner !== order.owner || quote.action !== order.action || quote.inputMicros !== order.amountMicros
    || !/^[1-9]\d{0,11}$/.test(quote.minOutMicros) || !/^[1-9]\d{0,19}$/.test(quote.expectedOutMicros)
    || BigInt(quote.expectedOutMicros) < BigInt(quote.minOutMicros) || !Number.isSafeInteger(quote.expiresAtMs)
    || quote.expiresAtMs <= Date.now() || !Number.isSafeInteger(quote.lastValidBlockHeight)
    || (order.minOutMicros === null ? quote.transaction !== null : quote.transaction === null || quote.minOutMicros !== order.minOutMicros)) {
    throw new Error("The prepared quote does not match the requested action.");
  }
  return quote;
}

function reviewPredictEnvelope(quote: PredictTransaction, units: number) {
  if (!quote.transaction || Date.now() >= quote.expiresAtMs) throw new Error("Get a fresh quote before signing.");
  const bytes = Uint8Array.from(atob(quote.transaction), (character) => character.charCodeAt(0));
  if (bytes.length > 1232) throw new Error("Unexpected Devnet transaction size.");
  const decoded = getTransactionDecoder().decode(bytes);
  const message = getCompiledTransactionMessageDecoder().decode(decoded.messageBytes);
  if (Object.keys(decoded.signatures).length !== 1 || !Object.entries(decoded.signatures).some(([owner, signature]) => owner === quote.owner && signature === null)
    || message.version !== 0 || message.header.numSignerAccounts !== 1 || message.staticAccounts[0] !== quote.owner
    || message.addressTableLookups?.length || message.instructions.length !== 5) throw new Error("Unexpected prediction transaction authority.");
  const [budget, collateralAta, yesAta, noAta, action] = message.instructions;
  const key = (index: number | undefined) => index === undefined ? undefined : message.staticAccounts[index];
  if (!budget || key(budget.programAddressIndex) !== BUDGET || budget.data?.[0] !== 2 || budget.data.length !== 5
    || new DataView(budget.data.buffer, budget.data.byteOffset, budget.data.byteLength).getUint32(1, true) !== units
    || (budget.accountIndices?.length ?? 0) !== 0 || !action || key(action.programAddressIndex) !== PROGRAM) {
    throw new Error("Unexpected programs in the prediction transaction.");
  }

  const atas = [collateralAta, yesAta, noAta].map((instruction, index) => {
    const accounts = instruction?.accountIndices?.map(key);
    const expectedMint = [COLLATERAL, quote.yesMint, quote.noMint][index];
    if (!instruction || !accounts || key(instruction.programAddressIndex) !== ATA || instruction.data?.length !== 1
      || instruction.data[0] !== 1 || accounts.length !== 6 || accounts[0] !== quote.owner || !accounts[1]
      || accounts[2] !== quote.owner || accounts[3] !== expectedMint || accounts[4] !== SYSTEM || accounts[5] !== TOKEN) {
      throw new Error("Unexpected prediction token account instruction.");
    }
    return accounts[1];
  });

  return { bytes, atas, accounts: action.accountIndices?.map(key), data: action.data };
}

export function reviewOutcomeTransaction(quote: OutcomeQuote): Uint8Array {
  const { bytes, accounts, data, atas } = reviewPredictEnvelope(quote, HEAVY_UNITS);
  const kind = quote.action;
  const claim = kind === "claim";
  if (!accounts || !data || accounts.length !== (claim ? 10 : 12) || accounts[0] !== quote.owner || accounts[1] !== quote.market
    || accounts[2] !== COLLATERAL || accounts[3] !== quote.yesMint || accounts[4] !== quote.noMint
    || accounts[6] !== atas[claim ? 1 : 0] || accounts[7] !== atas[claim ? 2 : 1] || accounts[8] !== atas[claim ? 0 : 2]
    || accounts[claim ? 9 : 11] !== TOKEN || data.length !== (claim ? 16 : 25)
    || !(claim ? CLAIM : SWAP).every((byte, index) => data[index] === byte)) throw new Error("Prediction instruction does not match the review.");
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (claim ? view.getBigUint64(8, true).toString() !== quote.minOutMicros
    : data[8] !== DIRECTIONS[kind] || view.getBigUint64(9, true).toString() !== quote.inputMicros
      || view.getBigUint64(17, true).toString() !== quote.minOutMicros) throw new Error("The prediction instruction changed the amounts you approved.");
  return bytes;
}

export async function getLiquidityQuote(base: string, order: { market: string; owner: string; action: LiquidityAction; amountAtoms: string }) {
  const response = await fetch(`${base.replace(/\/$/, "")}/v1/workspace/predict/prepare-liquidity`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(order), signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error("PREDICT could not prepare this action. Check your Devnet balances and the market status.");
  const quote = await response.json() as LiquidityQuote;
  if (quote.programId !== PROGRAM || quote.collateralMint !== COLLATERAL || quote.market !== order.market
    || quote.owner !== order.owner || quote.action !== order.action || quote.amountAtoms !== order.amountAtoms
    || !Number.isSafeInteger(quote.expiresAtMs) || quote.expiresAtMs <= Date.now()
    || !Number.isSafeInteger(quote.lastValidBlockHeight) || quote.lastValidBlockHeight < 1 || typeof quote.transaction !== "string"
    || ![quote.cashChange, quote.yesChange, quote.noChange, quote.shareChange].every((delta) => typeof delta === "string" && /^-?\d{1,39}$/.test(delta))) {
    throw new Error("The prepared liquidity action does not match the request.");
  }
  return quote;
}

export async function reviewLiquidityTransaction(quote: LiquidityQuote) {
  const { bytes, accounts, data, atas } = reviewPredictEnvelope(quote, quote.action === "redeemPair" ? DEFAULT_UNITS : HEAVY_UNITS);
  const encode = getAddressEncoder();
  const marketSeed = encode.encode(address(quote.market));
  const ownerSeed = encode.encode(address(quote.owner));
  const venuePda = (seed: string, owner = false) => getProgramDerivedAddress({ programAddress: address(PROGRAM),
    seeds: owner ? [seed, marketSeed, ownerSeed] : [seed, marketSeed] });
  const ataPda = (mint: string) => getProgramDerivedAddress({ programAddress: address(ATA),
    seeds: [ownerSeed, encode.encode(address(TOKEN)), encode.encode(address(mint))] });
  const [[yes], [no], [vault], [lp]] = await Promise.all([venuePda("yes_mint"), venuePda("no_mint"), venuePda("vault"), venuePda("lp", true)]);
  const [[userCash], [userYes], [userNo]] = await Promise.all([ataPda(COLLATERAL), ataPda(yes), ataPda(no)]);
  if (quote.yesMint !== yes || quote.noMint !== no || atas[0] !== userCash || atas[1] !== userYes || atas[2] !== userNo) {
    throw new Error("Unexpected prediction liquidity token accounts.");
  }
  const ownerMarket = [quote.owner, quote.market];
  const expected = {
    deposit: [...ownerMarket, COLLATERAL, vault, userCash, lp, SYSTEM, TOKEN],
    withdraw: [...ownerMarket, COLLATERAL, yes, no, lp, userYes, userNo, TOKEN],
    claimResiduals: [...ownerMarket, yes, no, lp, userYes, userNo, TOKEN],
    redeemPair: [...ownerMarket, COLLATERAL, yes, no, vault, userYes, userNo, userCash, TOKEN],
  }[quote.action];
  const length = quote.action === "withdraw" ? 24 : quote.action === "claimResiduals" ? 8 : 16;
  if (!accounts || accounts.length !== expected.length || !expected.every((account, index) => accounts[index] === account)
    || !data || data.length !== length || !LP_DISCRIMINATORS[quote.action].every((byte, index) => data[index] === byte)) {
    throw new Error("The instruction does not match the reviewed liquidity action.");
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const amount = length === 8 ? BigInt(0) : view.getBigUint64(8, true);
  const exact = length === 24 ? amount + (view.getBigUint64(16, true) << BigInt(64)) : amount;
  if (exact.toString() !== quote.amountAtoms || Date.now() >= quote.expiresAtMs) throw new Error("The amount changed or the review expired.");
  return bytes;
}
