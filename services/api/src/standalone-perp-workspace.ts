import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { ComputeBudgetProgram, PublicKey, TransactionMessage, VersionedTransaction } from '@solana/web3.js';
import { ConnectionSolanaDeploymentIdentityReadPort, createStandaloneTestPerpWire, verifySolanaDevnetDeploymentIdentity } from '@naryx/adapter-solana';
import { associatedTokenAddress, decodeTestPerpMarket, decodeTestPerpPosition, decodeTokenAccount,
  testPerpOraclePricePerLot, testPerpSlippageBps } from './solana-devnet-test-perp.js';

const ROOT = new URL('../../../deployments/solana/devnet/', import.meta.url);
const BPS = 10_000n;
const PRICE_MOVE_BPS = 50n;
const U64_MAX = (1n << 64n) - 1n;
const FAUCET_LIMIT = 10_000_000_000n;
const KEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const ATOMS = /^(?:0|[1-9]\d{0,19})$/;
const ACTIONS = ['claim', 'deposit', 'withdraw', 'long', 'short', 'close'] as const;
type Action = typeof ACTIONS[number];

function ceil(value: bigint, denominator: bigint) { return (value + denominator - 1n) / denominator; }

export function parseStandalonePerpOrder(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid order');
  const body = value as Record<string, unknown>;
  const action = ACTIONS.find((choice) => choice === body.action);
  if (action === undefined || typeof body.owner !== 'string' || !KEY.test(body.owner)
    || typeof body.amountAtoms !== 'string' || !ATOMS.test(body.amountAtoms) || BigInt(body.amountAtoms) > U64_MAX) throw new Error('Invalid order');
  return { owner: body.owner, action, amount: BigInt(body.amountAtoms) };
}

export function loadStandalonePerpWorkspace(environment: NodeJS.ProcessEnv) {
  const rpcUrl = environment.NARYX_SOLANA_DEVNET_RPC_URL;
  if (!rpcUrl) return null;
  const release = JSON.parse(readFileSync(new URL('release.json', ROOT), 'utf8')) as {
    governance: { marketOwner: string; upgradeAuthority: string };
    domainManifest: { domainId: string };
    programs: { core: { programId: string }; testPerp: { programId: string; programDataAddress: string; deploymentSlot: number;
      programDataHeaderIdentity: string; programElfSha256: string } };
    testAssets: { quoteMint: string; quoteDecimals: number; quoteFaucetAuthority: string };
    accounts: { testPerpMarket: string; collateralVault: string; feeVault: string; insuranceVault: string };
    market: { oracle: string; feedIdHex: string; baseLotAtoms: string; quoteTickAtomsPerBaseLot: string };
  };
  const idl = JSON.parse(readFileSync(new URL('test-perp/idl/naryx_test_perp.json', ROOT), 'utf8'));
  const coreIdl = JSON.parse(readFileSync(new URL('test-perp/idl/naryx_core.devnet-test-perp.json', ROOT), 'utf8')) as {
    accounts: { name: string; discriminator: number[] }[];
  };
  const openPackage = coreIdl.accounts.find((account) => account.name === 'OpenCashCarryPackage');
  if (!openPackage) throw new Error('Released cash-and-carry account layout is missing');
  const core = new PublicKey(release.programs.core.programId);
  const domain = Buffer.from(release.domainManifest.domainId, 'ascii');
  const domainPrefix = Buffer.alloc(4 + domain.length);
  domainPrefix.writeUInt32LE(domain.length);
  domain.copy(domainPrefix, 4);
  const domainOffset = openPackage.discriminator.length + 1;
  const traderOffset = domainOffset + domainPrefix.length + 4 + 32;
  const packageTag = Buffer.from(openPackage.discriminator).toString('base64');
  const published = release.programs.testPerp;
  const program = new PublicKey(published.programId);
  const market = new PublicKey(release.accounts.testPerpMarket);
  const mint = new PublicKey(release.testAssets.quoteMint);
  const oracle = new PublicKey(release.market.oracle);
  const vaults = [release.accounts.collateralVault, release.accounts.feeVault, release.accounts.insuranceVault].map((value) => new PublicKey(value));
  const wire = createStandaloneTestPerpWire(rpcUrl, program, idl);
  const rpc = wire.connection;
  const identity = new ConnectionSolanaDeploymentIdentityReadPort(rpcUrl);
  let cachedIdentity: { until: number; qualified: Promise<unknown> } | undefined;

  async function qualify(fresh: boolean) {
    if (fresh || !cachedIdentity || Date.now() >= cachedIdentity.until) {
      const qualified = verifySolanaDevnetDeploymentIdentity([{
        name: 'test_perp', programId: published.programId, programDataAddress: published.programDataAddress,
        deploymentSlot: BigInt(published.deploymentSlot), upgradeAuthority: { kind: 'EXACT', authority: release.governance.upgradeAuthority },
        programDataHeaderIdentity: Buffer.from(published.programDataHeaderIdentity, 'hex'), programElfSha256: Buffer.from(published.programElfSha256, 'hex'),
      }], identity).catch((error: unknown) => { cachedIdentity = undefined; throw error; });
      cachedIdentity = { until: Date.now() + 30_000, qualified };
    }
    await cachedIdentity.qualified;
  }

  async function snapshot(ownerAddress: string | null, fresh = false) {
    await qualify(fresh);
    const owner = ownerAddress === null ? null : new PublicKey(ownerAddress);
    const position = owner ? wire.position(market, owner) : null;
    const ata = owner ? associatedTokenAddress(owner, mint) : null;
    const addresses = [market, oracle, mint, ...(position && ata ? [position, ata] : [])];
    const result = await rpc.getMultipleAccountsInfoAndContext(addresses, 'confirmed');
    const [marketRow, oracleRow, mintRow, positionRow, ataRow] = result.value;
    if (!marketRow?.owner.equals(program) || !oracleRow || !mintRow?.owner.equals(wire.tokenProgram)) throw new Error('Test perpetual accounts unavailable');
    const config = decodeTestPerpMarket(marketRow.data);
    if (config.owner !== release.governance.marketOwner || config.collateralMint !== mint.toBase58() || config.oracle !== oracle.toBase58()
      || config.feedIdHex !== release.market.feedIdHex || config.baseLotAtoms.toString() !== release.market.baseLotAtoms
      || config.quoteTickAtomsPerBaseLot.toString() !== release.market.quoteTickAtomsPerBaseLot
      || config.collateralDecimals !== release.testAssets.quoteDecimals || config.baseDecimals !== 9
      || config.collateralVault !== vaults[0]!.toBase58() || config.feeVault !== vaults[1]!.toBase58()
      || config.insuranceVault !== vaults[2]!.toBase58()) throw new Error('Test perpetual market configuration changed');
    const token = ataRow ? decodeTokenAccount(ataRow.data) : null;
    if (token && (!ataRow?.owner.equals(wire.tokenProgram) || token.owner !== ownerAddress || token.mint !== mint.toBase58())) throw new Error('Collateral account identity changed');
    const state = positionRow ? decodeTestPerpPosition(positionRow.data) : null;
    if (state && (!positionRow?.owner.equals(program) || state.owner !== ownerAddress || state.market !== market.toBase58())) throw new Error('Position identity changed');
    const faucet = mintRow.data.length === 82 && mintRow.data.readUInt32LE(0) === 1 && mintRow.data[44] === config.collateralDecimals
      && mintRow.data[45] === 1 && mintRow.data.readUInt32LE(46) === 0
      && new PublicKey(mintRow.data.subarray(4, 36)).equals(wire.faucet) && wire.faucet.toBase58() === release.testAssets.quoteFaucetAuthority;
    const [blockTime, packageAccounts] = await Promise.all([
      rpc.getBlockTime(result.context.slot),
      owner && state?.delegate === PublicKey.default.toBase58() ? rpc.getProgramAccounts(core, {
        commitment: 'confirmed', minContextSlot: result.context.slot, dataSlice: { offset: 0, length: 0 },
        filters: [{ memcmp: { offset: 0, encoding: 'base64', bytes: packageTag } },
          { memcmp: { offset: domainOffset, encoding: 'base64', bytes: domainPrefix.toString('base64') } },
          { memcmp: { offset: traderOffset, bytes: owner.toBase58() } }],
      }) : [],
    ]);
    let price: ReturnType<typeof testPerpOraclePricePerLot> | null = null;
    if (blockTime !== null) {
      try { price = testPerpOraclePricePerLot(config, { address: oracle.toBase58(), owner: oracleRow.owner.toBase58(), data: oracleRow.data }, BigInt(blockTime)); }
      catch { /* Balance and position reads remain available when the oracle cannot support trading. */ }
    }
    return { owner, position, ata, ataExists: Boolean(ataRow), config, state, faucet, price, walletAtoms: token?.amount ?? 0n,
      delegated: packageAccounts.length > 0 || (state !== null && state.delegate !== PublicKey.default.toBase58()), slot: result.context.slot };
  }

  function tradeTerms(input: { action: Action; amount: bigint }, snap: Awaited<ReturnType<typeof snapshot>>) {
    const base = snap.state?.baseLots ?? 0n;
    const reduceOnly = input.action === 'close';
    const buy = reduceOnly ? base < 0n : input.action === 'long';
    const lots = reduceOnly ? (base < 0n ? -base : base) : input.amount / snap.config.baseLotAtoms;
    if (!snap.state || !snap.price || lots <= 0n || (!reduceOnly && input.amount % snap.config.baseLotAtoms !== 0n)) throw new Error('Choose an exact SOL lot on a funded position with a current oracle');
    if (!reduceOnly && (snap.config.pauseOpens || (base > 0n && !buy) || (base < 0n && buy))) throw new Error('Close the current position before opening exposure in the other direction');
    const positionAfter = base + (buy ? lots : -lots);
    if (positionAfter > snap.config.maxPositionLots || positionAfter < -snap.config.maxPositionLots) throw new Error('The order exceeds the market position limit');
    const slippage = testPerpSlippageBps(snap.config, lots);
    const mark = snap.price.pricePerLot;
    const fill = buy ? ceil(mark * (BPS + slippage), BPS) : mark * (BPS - slippage) / BPS;
    const tick = snap.config.quoteTickAtomsPerBaseLot;
    const ceiling = ceil(fill * (BPS + PRICE_MOVE_BPS), BPS);
    const limitTicks = buy ? ceil(ceiling, tick) : (fill * (BPS - PRICE_MOVE_BPS) / BPS) / tick;
    const highest = buy ? limitTicks * tick : ceiling;
    const maximumFeeAtoms = ceil(highest * lots * BigInt(snap.config.takerFeeBps), BPS);
    if (fill === 0n || limitTicks === 0n || limitTicks * tick > U64_MAX || maximumFeeAtoms > U64_MAX) throw new Error('Price or fee outside the venue bounds');
    return { buy, lots, limitTicks, expirySlot: BigInt(snap.slot) + 100n, reduceOnly, maximumFeeAtoms, fill };
  }

  return {
    async view(owner: string | null) {
      const state = await snapshot(owner);
      return { market: market.toBase58(), lotAtoms: state.config.baseLotAtoms.toString(), tickAtomsPerLot: state.config.quoteTickAtomsPerBaseLot.toString(),
        quoteDecimals: state.config.collateralDecimals, oraclePricePerLot: state.price?.pricePerLot.toString() ?? null, openingsPaused: state.config.pauseOpens,
        walletAtoms: state.walletAtoms.toString(), marginAtoms: state.state?.collateralAtoms.toString() ?? '0', lots: state.state?.baseLots.toString() ?? '0',
        initialized: state.state !== null, delegated: state.delegated, faucet: state.faucet };
    },
    async prepare(input: ReturnType<typeof parseStandalonePerpOrder>) {
      const snap = await snapshot(input.owner, true);
      const { owner, position, ata } = snap;
      if (!owner || !position || !ata || snap.delegated) throw new Error('This position belongs to a package strategy');
      const { action, amount } = input;
      const instructions = [ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 })];
      let wireTrade: Record<string, string | boolean> | null = null;
      if (action === 'claim') {
        if (!snap.faucet || amount <= 0n || amount > FAUCET_LIMIT) throw new Error('Test collateral faucet unavailable for this amount');
        if (!snap.ataExists) instructions.push(wire.createAta(owner, ata, owner, mint));
        instructions.push(wire.claim(owner, mint, wire.faucet, ata, amount));
      } else if (action === 'deposit') {
        if (amount <= 0n || amount > snap.walletAtoms) throw new Error('Insufficient wallet test USDC');
        if (!snap.state) instructions.push(wire.initialize(owner, market, position));
        instructions.push(wire.deposit(owner, market, position, vaults[0]!, ata, amount));
      } else if (action === 'withdraw') {
        if (!snap.state || !snap.price || snap.state.baseLots !== 0n || amount <= 0n || amount > snap.state.collateralAtoms) throw new Error('Withdraw from a flat position with a current oracle');
        if (!snap.ataExists) instructions.push(wire.createAta(owner, ata, owner, mint));
        instructions.push(wire.withdraw(owner, market, position, oracle, vaults, ata, amount));
      } else {
        if (action === 'close' && amount !== 0n) throw new Error('A full close takes the current position size');
        const terms = tradeTerms(input, snap);
        const intent = randomBytes(32);
        const receipt = wire.receipt(position, intent);
        instructions.push(wire.trade({ owner, market, position, oracle, vaults, receipt, intent, buy: terms.buy, lots: terms.lots,
          limitTicks: terms.limitTicks, expirySlot: terms.expirySlot, reduceOnly: terms.reduceOnly, maxFee: terms.maximumFeeAtoms }));
        wireTrade = { intent: intent.toString('hex'), receipt: receipt.toBase58(), buy: terms.buy, lots: terms.lots.toString(),
          limitTicks: terms.limitTicks.toString(), expirySlot: terms.expirySlot.toString(), reduceOnly: terms.reduceOnly,
          maximumFeeAtoms: terms.maximumFeeAtoms.toString(), expectedPricePerLot: terms.fill.toString() };
      }
      const block = await rpc.getLatestBlockhash({ commitment: 'confirmed', minContextSlot: snap.slot });
      const tx = new VersionedTransaction(new TransactionMessage({ payerKey: owner, recentBlockhash: block.blockhash, instructions }).compileToV0Message());
      const preview = await rpc.simulateTransaction(tx, { sigVerify: false, commitment: 'confirmed', minContextSlot: snap.slot });
      if (preview.value.err) throw new Error('Devnet simulation refused this action');
      return { action, owner: input.owner, amountAtoms: amount.toString(), trade: wireTrade, transaction: Buffer.from(tx.serialize()).toString('base64'),
        lastValidBlockHeight: block.lastValidBlockHeight, expiresAtMs: Date.now() + 30_000 };
    },
    async status(ownerAddress: string, signature: string, blockHeight: number, intentHex: string | null) {
      await qualify(false);
      const owner = new PublicKey(ownerAddress);
      const position = wire.position(market, owner);
      const ata = associatedTokenAddress(owner, mint);
      const status = (await rpc.getSignatureStatuses([signature], { searchTransactionHistory: true })).value[0];
      if (!status || status.confirmationStatus === 'processed') {
        const expired = !status && (await rpc.getBlockHeight('finalized')) > blockHeight;
        return { state: expired ? 'expired' : 'pending' };
      }
      const tx = await rpc.getTransaction(signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 });
      if (!tx?.meta) return { state: 'pending' };
      const { staticAccountKeys, compiledInstructions } = tx.transaction.message;
      if (!staticAccountKeys[0]?.equals(owner)) throw new Error('Transaction belongs to another wallet');
      const references = (key: PublicKey) => compiledInstructions.some((ix) => staticAccountKeys[ix.programIdIndex]?.equals(program)
        && ix.accountKeyIndexes.some((index) => staticAccountKeys[index]?.equals(key)));
      if (!references(position) && !references(ata)) throw new Error('Transaction does not reference this test perpetual account');
      if (tx.meta.err) return { state: 'failed' };
      if (intentHex !== null) {
        const intent = Buffer.from(intentHex, 'hex');
        const receipt = wire.receipt(position, intent);
        if (!references(receipt)) throw new Error('Trade receipt is not bound to the submitted transaction');
        const row = await rpc.getAccountInfo(receipt, { commitment: 'confirmed', minContextSlot: tx.slot });
        if (!row?.owner.equals(program)) return { state: 'pending' };
        return { state: 'confirmed', trade: wire.readReceipt(row.data, owner, market, position, intent), feeLamports: tx.meta.fee };
      }
      const index = staticAccountKeys.findIndex((key) => key.equals(ata));
      const before = tx.meta.preTokenBalances?.find((row) => row.accountIndex === index && row.mint === mint.toBase58());
      const after = tx.meta.postTokenBalances?.find((row) => row.accountIndex === index && row.mint === mint.toBase58());
      return { state: 'confirmed', cashChange: before || after ? (BigInt(after?.uiTokenAmount.amount ?? '0') - BigInt(before?.uiTokenAmount.amount ?? '0')).toString() : null,
        feeLamports: tx.meta.fee };
    },
  };
}
