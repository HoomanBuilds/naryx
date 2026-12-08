import { createRequire } from 'node:module';
import type * as Predict from '@pm-amm/sdk';
import {
  createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync, unpackAccount,
} from '@solana/spl-token';
import {
  ComputeBudgetProgram, PublicKey, TransactionMessage, VersionedTransaction, type TransactionInstruction,
} from '@solana/web3.js';
import { createBoundedSolanaConnection } from './bounded-connection.js';
import type { AccountInfo } from '@solana/web3.js';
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
export type PredictDevnetLiquidityAction = 'deposit' | 'withdraw' | 'claimResiduals' | 'redeemPair';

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

  function liquidityShares(account: AccountInfo<Buffer> | null, owner: PublicKey, market: PublicKey) {
    if (!account || account.lamports === 0) return 0n;
    if (!account.owner.equals(programId)) throw new Error('PREDICT liquidity account has the wrong program');
    const row = predict.program.coder.accounts.decode<Predict.LpPositionAccount>('lpPosition', account.data);
    if (!row.owner.equals(owner) || !row.market.equals(market)) throw new Error('PREDICT liquidity account has the wrong owner or market');
    return BigInt(row.shares.toString());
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
      const { market, marketKey } = await readMarket(address);
      const { addresses } = userAccounts(owner, market);
      const lpAddress = predict.lpPosition(marketKey, owner);
      const [cash, yes, no, lp] = await connection.getMultipleAccountsInfo([...addresses, lpAddress]);
      const tokens = [cash, yes, no].map((row, index) => row ? unpackAccount(addresses[index]!, row).amount.toString() : '0');
      return { collateralMicros: tokens[0]!, yesMicros: tokens[1]!, noMicros: tokens[2]!, outcome: outcome(market),
        liquidityShares: liquidityShares(lp ?? null, owner, marketKey).toString() };
    },
    async positions(ownerAddress: string) {
      await qualify();
      const owner = new PublicKey(ownerAddress);
      const results = await readMarkets();
      const found = results.flatMap((row) => row.status === 'fulfilled' ? [row.value] : []);
      const accounts = found.flatMap(({ market, marketKey }) => [
        ...userAccounts(owner, market).addresses.slice(1), predict.lpPosition(marketKey, owner),
      ]);
      const rows = accounts.length ? await connection.getMultipleAccountsInfo(accounts) : [];
      const positions = found.flatMap(({ approval, market, marketKey }, index) => {
        const offset = index * 3;
        const yesRow = rows[offset];
        const noRow = rows[offset + 1];
        const yes = yesRow ? unpackAccount(accounts[offset]!, yesRow).amount : 0n;
        const no = noRow ? unpackAccount(accounts[offset + 1]!, noRow).amount : 0n;
        const shares = liquidityShares(rows[offset + 2] ?? null, owner, marketKey);
        return yes === 0n && no === 0n && shares === 0n ? [] : [{ ...approval, yesMicros: yes.toString(), noMicros: no.toString(),
          liquidityShares: shares.toString(), outcome: outcome(market) }];
      });
      return { positions, unavailableMarkets: results.length - found.length };
    },
    async prepareLiquidity(input: { market: string; owner: string; action: PredictDevnetLiquidityAction; amount: bigint }) {
      await qualify(true);
      const owner = new PublicKey(input.owner);
      const { approval, marketKey, market } = await readMarket(input.market);
      const amount = input.amount;
      const action = input.action;
      if (action === 'deposit' && (amount < MIN_SIZE || amount > BUY_LIMIT_MICROS || market.resolved || Date.now() >= approval.closeAtMs)) {
        throw new Error('Choose an open market and a deposit within the permitted Devnet range');
      }
      if (action === 'withdraw' && (market.resolved || amount <= 0n || amount >= 1n << 128n)) throw new Error('LP withdrawal is unavailable');
      if (action === 'redeemPair' && (amount <= 0n || amount >= 1n << 64n)) throw new Error('Invalid pair redemption amount');
      if (action === 'claimResiduals' && amount !== 0n) throw new Error('Residual claims take no amount');

      const { mints, addresses } = userAccounts(owner, market);
      const lp = predict.lpPosition(marketKey, owner);
      const watched = [...addresses, lp];
      const before = await connection.getMultipleAccountsInfoAndContext(watched);
      const metrics = (rows: readonly (AccountInfo<Buffer> | null)[]) => {
        const [cash, yes, no] = addresses.map((address, index) => {
          const row = rows[index];
          return row ? unpackAccount(address, row).amount : 0n;
        });
        return { cash: cash!, yes: yes!, no: no!, shares: liquidityShares(rows[3] ?? null, owner, marketKey) };
      };
      const balance = metrics(before.value);
      if ((action === 'withdraw' && amount > balance.shares) || (action === 'claimResiduals' && balance.shares === 0n)
        || (action === 'redeemPair' && (amount > balance.yes || amount > balance.no))) throw new Error('The Devnet position does not cover this action');
      const params = { signer: owner, market: marketKey, collateralMint: collateral };
      const ix = await (action === 'deposit' ? predict.ix.depositLiquidity({ ...params, amount })
        : action === 'withdraw' ? predict.ix.withdrawLiquidity({ ...params, sharesToBurn: amount })
          : action === 'redeemPair' ? predict.ix.redeemPair({ ...params, amount }) : predict.ix.claimLpResiduals(params));
      const block = await connection.getLatestBlockhash({ commitment: 'confirmed', minContextSlot: before.context.slot });
      const units = action === 'redeemPair' ? CU.DEFAULT : CU.HEAVY;
      const instructions = [ComputeBudgetProgram.setComputeUnitLimit({ units }),
        ...mints.map((mint, index) => createAssociatedTokenAccountIdempotentInstruction(owner, addresses[index]!, owner, mint)), ix];
      const tx = new VersionedTransaction(new TransactionMessage({ payerKey: owner, recentBlockhash: block.blockhash, instructions }).compileToV0Message());
      const simulation = await connection.simulateTransaction(tx, { sigVerify: false, commitment: 'confirmed', minContextSlot: before.context.slot,
        accounts: { addresses: watched.map((address) => address.toBase58()), encoding: 'base64' } });
      const simulated = simulation.value.accounts;
      if (simulation.value.err || simulated?.length !== watched.length) throw new Error('PREDICT could not simulate this liquidity action');
      const after = metrics(simulated.map((row) => {
        if (!row) return null;
        const encoded = row.data[0];
        if (encoded === undefined || row.data[1] !== 'base64') throw new Error('Unexpected PREDICT simulation encoding');
        return { ...row, owner: new PublicKey(row.owner), data: Buffer.from(encoded, 'base64') };
      }));
      const change = { cash: after.cash - balance.cash, yes: after.yes - balance.yes, no: after.no - balance.no, shares: after.shares - balance.shares };
      const valid = action === 'deposit' ? change.cash === -amount && change.shares > 0n
        : action === 'withdraw' ? change.shares === -amount && (change.yes > 0n || change.no > 0n)
          : action === 'redeemPair' ? change.cash === amount && change.yes === -amount && change.no === -amount
            : change.cash === 0n && change.shares === 0n && (change.yes > 0n || change.no > 0n);
      if (!valid) throw new Error('The venue did not return the expected liquidity action');
      return { programId: PROGRAM_ID, collateralMint: COLLATERAL_MINT, market: input.market, owner: input.owner, action,
        yesMint: market.yesMint.toBase58(), noMint: market.noMint.toBase58(), amountAtoms: amount.toString(),
        cashChange: change.cash.toString(), yesChange: change.yes.toString(), noChange: change.no.toString(), shareChange: change.shares.toString(),
        expiresAtMs: Math.min(Date.now() + 25_000, action === 'deposit' ? approval.closeAtMs : Infinity), lastValidBlockHeight: block.lastValidBlockHeight,
        transaction: Buffer.from(tx.serialize()).toString('base64') };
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
          instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: CU.HEAVY }), ...setup, action],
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
