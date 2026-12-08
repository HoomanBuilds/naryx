import { readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { createPredictDevnetAdapter, type PredictDevnetAction, type PredictDevnetLiquidityAction, type PredictDevnetMarket } from '@naryx/adapter-solana';

const KEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const HEX = /^[a-f0-9]{64}$/;
const ATOMS = /^(?:0|[1-9]\d{0,11})$/;
const REFERENCE_ID = /^[A-Za-z0-9_:-]{1,128}$/;
const ACTIONS: readonly PredictDevnetAction[] = ['buyYes', 'buyNo', 'sellYes', 'sellNo', 'claim'];
const LIQUIDITY_ACTIONS: readonly PredictDevnetLiquidityAction[] = ['deposit', 'withdraw', 'claimResiduals', 'redeemPair'];

function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a prediction configuration object');
  return value as Record<string, unknown>;
}

function publicKey(value: unknown): string {
  if (typeof value !== 'string' || !KEY.test(value)) throw new Error('Invalid Solana public key');
  return value;
}

function uint(value: unknown): bigint {
  if (typeof value !== 'string' || !ATOMS.test(value)) throw new Error('Amount must be exact integer micro-units');
  return BigInt(value);
}

function hash(value: unknown): Buffer {
  if (typeof value !== 'string' || !HEX.test(value)) throw new Error('Invalid deployment hash');
  return Buffer.from(value, 'hex');
}

export function parsePredictMarketSelection(value: unknown) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 12) {
    throw new Error('Select one to twelve PREDICT Devnet markets');
  }
  const markets = value.map((raw: unknown) => {
    const row = object(raw);
    if (typeof row.title !== 'string' || !row.title.trim() || row.title.length > 120
      || typeof row.rules !== 'string' || !row.rules.trim() || row.rules.length > 4_096) {
      throw new Error('A prediction market requires a title and exact rules');
    }
    const referenceEventId = row.referenceEventId ?? null;
    if (referenceEventId !== null && (typeof referenceEventId !== 'string' || !REFERENCE_ID.test(referenceEventId))) {
      throw new Error('An optional reference event must have a valid exact identifier');
    }
    const referenceMarketId = row.referenceMarketId ?? null;
    if (referenceMarketId !== null && (referenceEventId === null || typeof referenceMarketId !== 'string' || !REFERENCE_ID.test(referenceMarketId))) {
      throw new Error('A reference market requires exact event and outcome identifiers');
    }
    return { address: publicKey(row.address), title: row.title, rules: row.rules, referenceEventId, referenceMarketId };
  });
  if (new Set(markets.map((market) => market.address)).size !== markets.length) throw new Error('Duplicate PREDICT market identity');
  return markets;
}

export function loadPredictDevnetWorkspace(environment: NodeJS.ProcessEnv) {
  const file = environment.NARYX_PREDICT_DEVNET_MANIFEST;
  const rpcUrl = environment.NARYX_SOLANA_DEVNET_RPC_URL;
  if (!file || !isAbsolute(file) || !rpcUrl) return null;
  const manifest = object(JSON.parse(readFileSync(file, 'utf8')));
  if (manifest.version !== 1 || !Array.isArray(manifest.markets)) {
    throw new Error('Expected a version 1 PREDICT Devnet manifest with reviewed markets');
  }
  const program = object(manifest.program);
  const source: unknown[] = manifest.markets;
  const markets: PredictDevnetMarket[] = parsePredictMarketSelection(source).map((market, index) => {
    const row = object(source[index]);
    if (typeof row.closeAtMs !== 'number' || !Number.isSafeInteger(row.closeAtMs) || row.closeAtMs <= 0) {
      throw new Error('An approved prediction market requires exact expiry');
    }
    return { ...market, authority: publicKey(row.authority), closeAtMs: row.closeAtMs };
  });
  return createPredictDevnetAdapter({ rpcUrl, markets, program: {
    name: 'predict_devnet', programId: publicKey(program.programId), programDataAddress: publicKey(program.programDataAddress),
    deploymentSlot: uint(program.deploymentSlot),
    upgradeAuthority: program.upgradeAuthority === null ? { kind: 'IMMUTABLE' } : { kind: 'EXACT', authority: publicKey(program.upgradeAuthority) },
    programDataHeaderIdentity: hash(program.programDataHeaderIdentity), programElfSha256: hash(program.programElfSha256),
  } });
}

export function parsePredictOrder(value: unknown) {
  const body = object(value);
  const action = ACTIONS.find((entry) => entry === body.action);
  if (action === undefined) throw new Error('Select a supported prediction action');
  return { market: publicKey(body.market), owner: publicKey(body.owner), action,
    amount: action === 'claim' ? 0n : uint(body.amountMicros), minOutput: body.minOutMicros === null ? null : uint(body.minOutMicros) };
}

export function parsePredictLiquidity(value: unknown) {
  const body = object(value);
  const action = LIQUIDITY_ACTIONS.find((entry) => entry === body.action);
  if (action === undefined || typeof body.amountAtoms !== 'string' || !/^(?:0|[1-9]\d{0,38})$/.test(body.amountAtoms)) {
    throw new Error('Select a supported liquidity action and exact integer amount');
  }
  return { market: publicKey(body.market), owner: publicKey(body.owner), action, amount: BigInt(body.amountAtoms) };
}

export function parsePredictRead(url: URL) {
  return { market: publicKey(url.searchParams.get('market')), owner: publicKey(url.searchParams.get('owner')) };
}
