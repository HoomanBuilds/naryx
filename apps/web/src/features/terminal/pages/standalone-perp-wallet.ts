import { address, getAddressEncoder, getProgramDerivedAddress } from "@solana/addresses";
import { getCompiledTransactionMessageDecoder } from "@solana/transaction-messages";
import { getTransactionDecoder } from "@solana/transactions";
import release from "../../../../../../deployments/solana/devnet/release.json" with { type: "json" };

export type PerpAction = "claim" | "deposit" | "withdraw" | "long" | "short" | "close";
export type PerpTrade = { intent: string; receipt: string; buy: boolean; lots: string; limitTicks: string;
  expirySlot: string; reduceOnly: boolean; maximumFeeAtoms: string; expectedPricePerLot: string };
export type PerpQuote = { action: PerpAction; owner: string; amountAtoms: string; transaction: string; trade: PerpTrade | null;
  lastValidBlockHeight: number; expiresAtMs: number };

const PROGRAM = release.programs.testPerp.programId;
export const NATIVE_PERP_MARKET = release.accounts.testPerpMarket;
const MINT = release.testAssets.quoteMint;
export const NATIVE_PERP_LOT_ATOMS = BigInt(release.market.baseLotAtoms);
export const NATIVE_PERP_TICK_ATOMS = BigInt(release.market.quoteTickAtomsPerBaseLot);
export const NATIVE_PERP_QUOTE_DECIMALS = release.testAssets.quoteDecimals;
const VAULTS = [release.accounts.collateralVault, release.accounts.feeVault, release.accounts.insuranceVault];
const ORACLE = release.market.oracle;
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const ATA = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const SYSTEM = "11111111111111111111111111111111";
const BUDGET = "ComputeBudget111111111111111111111111111111";
const U64 = (BigInt(1) << BigInt(64)) - BigInt(1);
const IDS = {
  init: [219, 192, 234, 71, 190, 191, 102, 80], claim: [89, 22, 221, 146, 151, 145, 82, 15],
  deposit: [242, 35, 198, 137, 82, 225, 242, 182], withdraw: [183, 18, 70, 156, 148, 109, 161, 34],
  trade: [72, 32, 149, 76, 50, 178, 95, 142],
} as const;

export function unsignedAtoms(value: unknown): value is string {
  return typeof value === "string" && /^(?:0|[1-9]\d{0,19})$/.test(value) && BigInt(value) <= U64;
}

export async function getStandalonePerpQuote(base: string, request: { owner: string; action: PerpAction; amountAtoms: string }) {
  const response = await fetch(`${base.replace(/\/$/, "")}/v1/workspace/native-perp/prepare`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request), signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    const reason = (await response.json().catch(() => null))?.error?.message;
    throw new Error(typeof reason === "string" ? reason.slice(0, 240) : "The Devnet market could not prepare the action.");
  }
  const quote = await response.json() as PerpQuote;
  if (quote.owner !== request.owner || quote.action !== request.action || quote.amountAtoms !== request.amountAtoms
    || !Number.isSafeInteger(quote.expiresAtMs) || quote.expiresAtMs <= Date.now() || !Number.isSafeInteger(quote.lastValidBlockHeight)
    || quote.lastValidBlockHeight <= 0 || typeof quote.transaction !== "string" || quote.transaction.length > 1700) {
    throw new Error("The Devnet transaction does not match the request.");
  }
  const order = request.action === "long" || request.action === "short" || request.action === "close";
  if (order) {
    const t = quote.trade;
    if (!t || !/^[0-9a-f]{64}$/.test(t.intent) || typeof t.buy !== "boolean" || t.reduceOnly !== (request.action === "close")
      || (request.action !== "close" && t.buy !== (request.action === "long"))
      || !unsignedAtoms(t.lots) || t.lots === "0" || !unsignedAtoms(t.limitTicks) || t.limitTicks === "0"
      || !unsignedAtoms(t.expirySlot) || t.expirySlot === "0" || !unsignedAtoms(t.maximumFeeAtoms)
      || !unsignedAtoms(t.expectedPricePerLot) || t.expectedPricePerLot === "0"
      || (request.action !== "close" && BigInt(t.lots) * NATIVE_PERP_LOT_ATOMS !== BigInt(request.amountAtoms))) {
      throw new Error("The order terms do not match the requested SOL trade.");
    }
  } else if (quote.trade !== null) throw new Error("Unexpected trade in a collateral transaction.");
  return quote;
}

export async function reviewStandalonePerpTransaction(quote: PerpQuote) {
  const bytes = Uint8Array.from(atob(quote.transaction), (ch) => ch.charCodeAt(0));
  if (bytes.length > 1232) throw new Error("Unexpected Devnet transaction size.");
  const transaction = getTransactionDecoder().decode(bytes);
  const message = getCompiledTransactionMessageDecoder().decode(transaction.messageBytes);
  if (Object.keys(transaction.signatures).length !== 1 || transaction.signatures[address(quote.owner)] !== null
    || message.version !== 0 || message.header.numSignerAccounts !== 1 || message.staticAccounts[0] !== quote.owner
    || message.addressTableLookups?.length || message.instructions.length < 2 || message.instructions.length > 3) throw new Error("Unexpected transaction authority or instructions.");
  const key = (index: number) => message.staticAccounts[index];
  const [budget, first, last] = message.instructions;
  if (!budget || !first || key(budget.programAddressIndex) !== BUDGET || budget.data?.length !== 5
    || budget.data[0] !== 2 || new DataView(budget.data.buffer, budget.data.byteOffset, 5).getUint32(1, true) !== 400_000
    || (budget.accountIndices?.length ?? 0) !== 0) throw new Error("Unexpected Solana compute or fee instruction.");
  const encode = getAddressEncoder();
  const owner = address(quote.owner);
  const market = address(NATIVE_PERP_MARKET);
  const derive = (program: string, seeds: Parameters<typeof getProgramDerivedAddress>[0]["seeds"]) =>
    getProgramDerivedAddress({ programAddress: address(program), seeds });
  const [[position], [ata]] = await Promise.all([
    derive(PROGRAM, ["test-perp-position", encode.encode(market), encode.encode(owner)]),
    derive(ATA, [encode.encode(owner), encode.encode(address(TOKEN)), encode.encode(address(MINT))]),
  ]);
  function matches(ix: NonNullable<typeof first>, program: string, accounts: readonly string[], prefix: readonly number[], length: number) {
    return key(ix.programAddressIndex) === program && ix.accountIndices?.length === accounts.length
      && ix.accountIndices.every((index, i) => key(index) === accounts[i])
      && ix.data?.length === length && prefix.every((byte, index) => ix.data?.[index] === byte);
  }
  if (last) {
    const createsAta = (quote.action === "claim" || quote.action === "withdraw")
      && matches(first, ATA, [owner, ata, owner, MINT, SYSTEM, TOKEN], [1], 1);
    const createsPosition = quote.action === "deposit" && matches(first, PROGRAM, [owner, market, position, SYSTEM], IDS.init, 8);
    if (!createsAta && !createsPosition) throw new Error("Unexpected Devnet setup instruction.");
  }
  const instruction = last ?? first;
  const t = quote.trade;
  if (t) {
    const hash = Uint8Array.from(t.intent.match(/.{2}/g) ?? [], (pair) => Number.parseInt(pair, 16));
    const [receipt] = await derive(PROGRAM, ["netting-residual-receipt", encode.encode(position), hash]);
    const accounts = [owner, market, position, ORACLE, ...VAULTS, receipt, TOKEN, SYSTEM];
    if (last || receipt !== t.receipt || !matches(instruction, PROGRAM, accounts, [...IDS.trade, ...hash], 74)) throw new Error("Unexpected trade accounts or receipt.");
    const data = instruction.data!;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    if (data[40] !== (t.buy ? 0 : 1) || view.getBigUint64(41, true).toString() !== t.lots
      || view.getBigUint64(49, true).toString() !== t.limitTicks || view.getBigUint64(57, true).toString() !== t.expirySlot
      || data[65] !== (t.reduceOnly ? 1 : 0) || view.getBigUint64(66, true).toString() !== t.maximumFeeAtoms) {
      throw new Error("The prepared trade changed the reviewed size, price, expiry or fees.");
    }
  } else {
    const actions = { claim: [owner, MINT, release.testAssets.quoteFaucetAuthority, ata, TOKEN],
      deposit: [owner, market, position, VAULTS[0]!, ata, TOKEN], withdraw: [owner, market, position, ORACLE, ...VAULTS, ata, TOKEN] };
    const action = quote.action;
    if (action !== "claim" && action !== "deposit" && action !== "withdraw") throw new Error("Missing trade instructions.");
    if (!matches(instruction, PROGRAM, actions[action], IDS[action], 16)) throw new Error("Unexpected collateral instruction.");
    const data = instruction.data!;
    if (new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(8, true).toString() !== quote.amountAtoms) throw new Error("The collateral amount changed.");
  }
  if (Date.now() >= quote.expiresAtMs) throw new Error("The review expired. Preview the action again.");
  return bytes;
}
