import { createRequire } from 'node:module';
import type * as Predict from '@pm-amm/sdk';
import {
  createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync, unpackAccount,
} from '@solana/spl-token';
import {
  ComputeBudgetProgram, PublicKey, TransactionMessage, VersionedTransaction, type TransactionInstruction,
} from '@solana/web3.js';
import { createBoundedSolanaConnection } from './bounded-connection.js';
import {
  captureSolanaDevnetProgramIdentity, ConnectionSolanaDeploymentIdentityReadPort, verifySolanaDevnetDeploymentIdentity,
  type SolanaDevnetProgramExpectation,
} from './deployment-identity.js';

const PROGRAM_ID = 'GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y';
const COLLATERAL_MINT = '3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ';
const BUY_LIMIT_MICROS = 100_000_000n;
const MIN_SIZE = 1_000n;
const MAX_SLIPPAGE_BPS = 250n;
const require = createRequire(import.meta.url);

export type PredictDevnetMarket = Readonly<{ address: string; authority: string; title: string; rules: string;
  closeAtMs: number; referenceEventId: string | null; referenceMarketId?: string | null }>;
export type PredictDevnetAction = 'buyYes' | 'buyNo' | 'sellYes' | 'sellNo' | 'claim';

const DIRECTIONS = { buyYes: 'usdcToYes', buyNo: 'usdcToNo', sellYes: 'yesToUsdc', sellNo: 'noToUsdc' } as const;

function readPredictDevnet(rpcUrl: string) {
  const programId = new PublicKey(PROGRAM_ID);
  const collateral = new PublicKey(COLLATERAL_MINT);
  const connection = createBoundedSolanaConnection(rpcUrl, 'confirmed');
  // The SDK publishes a CommonJS entry for Node because its Anchor peer exposes BN through CJS.
  const { PmAmmClient, CU } = require('@pm-amm/sdk') as typeof Predict;
  const predict = PmAmmClient.readOnly(connection, programId, collateral);

  async function readStandaloneMarket(address: string) {
    const marketKey = new PublicKey(address);
    const market = await predict.fetchMarket(marketKey);
    if (!market || !market.collateralMint.equals(collateral) || !market.group.equals(PublicKey.default)
      || !predict.marketPda(BigInt(market.marketId.toString())).equals(marketKey)) {
      throw new Error(`Market ${address} is not a standalone PREDICT Devnet market with the approved collateral`);
    }
    const closeAtMs = Number(market.endTs.toString()) * 1_000;
    if (!Number.isSafeInteger(closeAtMs) || closeAtMs <= 0) throw new Error(`Market ${address} has an invalid close time`);
    return { marketKey, market, closeAtMs };
  }

  return { programId, collateral, connection, predict, CU, readStandaloneMarket };
}

export async function capturePredictDevnetManifest(rpcUrl: string, requestedMarkets: readonly Omit<PredictDevnetMarket, 'authority' | 'closeAtMs'>[]) {
  const reader = readPredictDevnet(rpcUrl);
  const rpc = new ConnectionSolanaDeploymentIdentityReadPort(rpcUrl);
  const program = await captureSolanaDevnetProgramIdentity('predict_devnet', reader.programId, rpc);
  const markets = await Promise.all(requestedMarkets.map(async (row) => {
    const { market, closeAtMs } = await reader.readStandaloneMarket(row.address);
    return { ...row, authority: market.authority.toBase58(), closeAtMs };
  }));
  await verifySolanaDevnetDeploymentIdentity([{
    ...program,
    upgradeAuthority: program.upgradeAuthority ? { kind: 'EXACT', authority: program.upgradeAuthority } : { kind: 'IMMUTABLE' },
  }], rpc);
  return { version: 1, program: {
    programId: program.programId.toBase58(), programDataAddress: program.programDataAddress.toBase58(),
    deploymentSlot: program.deploymentSlot.toString(), upgradeAuthority: program.upgradeAuthority?.toBase58() ?? null,
    programDataHeaderIdentity: Buffer.from(program.programDataHeaderIdentity).toString('hex'),
    programElfSha256: Buffer.from(program.programElfSha256).toString('hex'),
  }, markets };
}

export function createPredictDevnetAdapter(options: {
  rpcUrl: string;
  program: SolanaDevnetProgramExpectation;
  markets: readonly PredictDevnetMarket[];
}) {
  const { programId, collateral, connection, predict, CU, readStandaloneMarket } = readPredictDevnet(options.rpcUrl);
  if (!new PublicKey(options.program.programId).equals(programId)) throw new Error('PREDICT Devnet program identity mismatch');
  const identityReader = new ConnectionSolanaDeploymentIdentityReadPort(options.rpcUrl);
  const approvals = new Map(options.markets.map((market) => [market.address, market]));

  async function readMarket(address: string) {
    const approval = approvals.get(address);
    if (!approval) throw new Error('Market is not enabled for PREDICT Devnet');
    const { marketKey, market, closeAtMs } = await readStandaloneMarket(address);
    if (!market.authority.equals(new PublicKey(approval.authority)) || closeAtMs !== approval.closeAtMs) {
      throw new Error('Prediction market does not match its approved identity');
    }
    return { approval, marketKey, market };
  }

  let recentQualification: Promise<unknown> | undefined;
  let qualifiedUntil = 0;
  async function qualify(fresh = false) {
    if (fresh) {
      await verifySolanaDevnetDeploymentIdentity([options.program], identityReader);
      return;
    }
    if (!recentQualification || Date.now() >= qualifiedUntil) {
      qualifiedUntil = Date.now() + 30_000;
      recentQualification = verifySolanaDevnetDeploymentIdentity([options.program], identityReader).catch((error: unknown) => {
        qualifiedUntil = 0;
        throw error;
      });
    }
    await recentQualification;
  }

  function userAccounts(owner: PublicKey, market: { yesMint: PublicKey; noMint: PublicKey }) {
    const mints = [collateral, market.yesMint, market.noMint] as const;
    const addresses = mints.map((mint) => getAssociatedTokenAddressSync(mint, owner));
    return { mints, addresses };
  }

  let catalogue: { until: number; markets: Promise<PromiseSettledResult<Awaited<ReturnType<typeof readMarket>>>[]> } | undefined;
  function readMarkets() {
    if (!catalogue || Date.now() >= catalogue.until) {
      catalogue = { until: Date.now() + 15_000, markets: Promise.allSettled(options.markets.map((row) => readMarket(row.address))) };
    }
    return catalogue.markets;
  }

  const outcome = (market: Awaited<ReturnType<typeof readMarket>>['market']) =>
    !market.resolved ? null : market.winningSide === 1 ? 'yes' : market.winningSide === 2 ? 'no' : 'unknown';

  async function balances(addresses: PublicKey[]) {
    if (addresses.length === 0) return [];
    return (await connection.getMultipleAccountsInfo(addresses)).map((account, index) =>
      account ? unpackAccount(addresses[index]!, account).amount : 0n);
  }

  return {
    async list() {
      await qualify();
      return (await readMarkets()).flatMap((row) => row.status === 'fulfilled'
        ? [{ ...row.value.approval, outcome: outcome(row.value.market) }] : []);
    },
    async position(address: string, ownerAddress: string) {
      await qualify();
      const owner = new PublicKey(ownerAddress);
      const { market } = await readMarket(address);
      const { addresses } = userAccounts(owner, market);
      const [cash, yes, no] = await balances(addresses);
      return { collateralMicros: cash!.toString(), yesMicros: yes!.toString(), noMicros: no!.toString(), outcome: outcome(market) };
    },
    async positions(ownerAddress: string) {
      await qualify();
      const owner = new PublicKey(ownerAddress);
      const results = await readMarkets();
      const found = results.flatMap((row) => row.status === 'fulfilled' ? [row.value] : []);
      const amounts = await balances(found.flatMap(({ market }) => userAccounts(owner, market).addresses.slice(1)));
      const positions = found.flatMap(({ approval, market }, index) => {
        const yes = amounts[index * 2]!;
        const no = amounts[index * 2 + 1]!;
        return yes === 0n && no === 0n ? [] : [{ ...approval, yesMicros: yes.toString(), noMicros: no.toString(), outcome: outcome(market) }];
      });
      return { positions, unavailableMarkets: results.length - found.length };
    },
    async prepare(input: { market: string; owner: string; action: PredictDevnetAction; amount: bigint; minOutput: bigint | null }) {
      await qualify(true);
      const owner = new PublicKey(input.owner);
      const { approval, marketKey, market } = await readMarket(input.market);
      if (input.action !== 'claim' && (market.resolved || Date.now() >= approval.closeAtMs)) throw new Error('Trading has closed');
      if (input.action === 'claim' && (!market.resolved || (market.winningSide !== 1 && market.winningSide !== 2))) throw new Error('Winning payouts are not available');
      if (input.action !== 'claim' && (input.amount < MIN_SIZE || input.amount > BUY_LIMIT_MICROS)) throw new Error('Size is outside the permitted Devnet range');

      const { mints, addresses } = userAccounts(owner, market);
      const outputIndex = input.action === 'buyYes' ? 1 : input.action === 'buyNo' ? 2 : 0;
      const outputAccount = addresses[outputIndex]!;
      const outputBefore = await connection.getAccountInfo(outputAccount);
      const balanceBefore = outputBefore ? unpackAccount(outputAccount, outputBefore).amount : 0n;
      const block = await connection.getLatestBlockhash('confirmed');
      const setup = mints.map((mint, index) => createAssociatedTokenAccountIdempotentInstruction(owner, addresses[index]!, owner, mint));
      function transaction(action: TransactionInstruction) {
        return new VersionedTransaction(new TransactionMessage({ payerKey: owner, recentBlockhash: block.blockhash,
          instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: CU.DEFAULT }), ...setup, action],
        }).compileToV0Message());
      }
      const action = (minOutput: bigint, claimAmount?: bigint) => input.action === 'claim'
        ? predict.ix.claimWinnings({ signer: owner, market: marketKey, collateralMint: collateral,
          ...(claimAmount === undefined ? {} : { amount: claimAmount }) })
        : predict.ix.swap({ signer: owner, market: marketKey, direction: DIRECTIONS[input.action], amountIn: input.amount,
          minOutput, creatorAuthority: market.authority, collateralMint: collateral });
      const preview = transaction(await action(1n));
      const simulation = await connection.simulateTransaction(preview, {
        sigVerify: false, commitment: 'confirmed', accounts: { addresses: [outputAccount.toBase58()], encoding: 'base64' },
      });
      const output = simulation.value.accounts?.[0];
      if (simulation.value.err || !output?.data?.[0] || output.data[1] !== 'base64') {
        throw new Error('The Devnet venue refused this action. Check balances, liquidity and market status.');
      }
      const balanceAfter = unpackAccount(outputAccount, {
        owner: new PublicKey(output.owner), executable: output.executable, lamports: output.lamports,
        data: Buffer.from(output.data[0], 'base64'),
      }).amount;
      const expected = balanceAfter - balanceBefore;
      if (expected <= 0n) throw new Error('No positive output was observed in simulation');
      const floor = (expected * (10_000n - MAX_SLIPPAGE_BPS) + 9_999n) / 10_000n;
      if (input.minOutput !== null && (input.minOutput < floor || input.minOutput > expected)) throw new Error('The quote moved. Get a fresh bounded quote.');
      const minOutput = input.minOutput ?? (input.action === 'claim' ? expected : floor);
      const unsigned = input.minOutput === null ? null : transaction(await action(minOutput, minOutput));
      return { programId: PROGRAM_ID, collateralMint: COLLATERAL_MINT, market: input.market, owner: input.owner, action: input.action,
        yesMint: market.yesMint.toBase58(), noMint: market.noMint.toBase58(),
        inputMicros: input.amount.toString(), expectedOutMicros: expected.toString(), minOutMicros: minOutput.toString(),
        expiresAtMs: Math.min(Date.now() + 25_000, input.action === 'claim' ? Infinity : approval.closeAtMs),
        lastValidBlockHeight: block.lastValidBlockHeight, transaction: unsigned ? Buffer.from(unsigned.serialize()).toString('base64') : null };
    },
    async status(signature: string, ownerAddress: string, marketAddress: string, lastValidBlockHeight: number) {
      if (!approvals.has(marketAddress)) throw new Error('Unknown PREDICT market');
      await qualify();
      const status = (await connection.getSignatureStatuses([signature], { searchTransactionHistory: true })).value[0];
      if (!status || status.confirmationStatus === 'processed') {
        const expired = !status && (await connection.getBlockHeight('finalized')) > lastValidBlockHeight;
        return { state: expired ? 'expired' : 'pending', feeLamports: null };
      }
      const evidence = await connection.getTransaction(signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 });
      if (!evidence?.meta) return { state: 'pending', feeLamports: null };
      const message = evidence.transaction.message;
      const keys = message.staticAccountKeys;
      if (keys[0]?.toBase58() !== ownerAddress || !message.compiledInstructions.some((instruction) => (
        keys[instruction.programIdIndex]?.equals(programId) && instruction.accountKeyIndexes.some((i) => keys[i]?.toBase58() === marketAddress)
      ))) throw new Error('Confirmation does not bind the requested wallet and market');
      const { market } = await readMarket(marketAddress);
      const { addresses, mints } = userAccounts(new PublicKey(ownerAddress), market);
      const changes = addresses.map((address, index) => {
        const accountIndex = keys.findIndex((key) => key.equals(address));
        const mint = mints[index]!.toBase58();
        const pre = evidence.meta?.preTokenBalances?.find((entry) => entry.accountIndex === accountIndex && entry.mint === mint);
        const post = evidence.meta?.postTokenBalances?.find((entry) => entry.accountIndex === accountIndex && entry.mint === mint);
        return pre || post ? (BigInt(post?.uiTokenAmount.amount ?? '0') - BigInt(pre?.uiTokenAmount.amount ?? '0')).toString() : null;
      });
      return { state: evidence.meta.err ? 'failed' : 'confirmed', feeLamports: evidence.meta.fee,
        collateralChangeMicros: changes[0] ?? null, yesChangeMicros: changes[1] ?? null, noChangeMicros: changes[2] ?? null };
    },
  };
}
