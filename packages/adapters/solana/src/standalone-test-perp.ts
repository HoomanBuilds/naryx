import anchor, { type Idl } from '@coral-xyz/anchor';
import { createAssociatedTokenAccountIdempotentInstruction, TOKEN_PROGRAM_ID } from '@solana/spl-token';
import { PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js';
import { createBoundedSolanaConnection } from './bounded-connection.js';

const { BN, BorshCoder } = anchor;

export function createStandaloneTestPerpWire(rpcUrl: string, program: PublicKey, idl: Idl) {
  const connection = createBoundedSolanaConnection(rpcUrl, 'confirmed');
  const coder = new BorshCoder(idl);
  const meta = (pubkey: PublicKey, isWritable = false, isSigner = false) => ({ pubkey, isWritable, isSigner });
  const system = meta(SystemProgram.programId);
  const token = meta(TOKEN_PROGRAM_ID);
  const instruction = (name: string, args: unknown, keys: ConstructorParameters<typeof TransactionInstruction>[0]['keys']) =>
    new TransactionInstruction({ programId: program, keys, data: coder.instruction.encode(name, args) });
  const integer = (n: bigint) => new BN(n.toString());

  return {
    connection,
    tokenProgram: TOKEN_PROGRAM_ID,
    position(market: PublicKey, owner: PublicKey) {
      return PublicKey.findProgramAddressSync([Buffer.from('test-perp-position'), market.toBuffer(), owner.toBuffer()], program)[0];
    },
    faucet: PublicKey.findProgramAddressSync([Buffer.from('test-collateral-faucet')], program)[0],
    receipt(position: PublicKey, intent: Uint8Array) {
      return PublicKey.findProgramAddressSync([Buffer.from('netting-residual-receipt'), position.toBuffer(), intent], program)[0];
    },
    createAta: createAssociatedTokenAccountIdempotentInstruction,
    initialize(owner: PublicKey, market: PublicKey, position: PublicKey) {
      return instruction('initialize_position', {}, [meta(owner, true, true), meta(market), meta(position, true), system]);
    },
    claim(owner: PublicKey, mint: PublicKey, faucet: PublicKey, ata: PublicKey, amount: bigint) {
      return instruction('claim_test_collateral', { amount: integer(amount) }, [meta(owner, false, true), meta(mint, true), meta(faucet), meta(ata, true), token]);
    },
    deposit(owner: PublicKey, market: PublicKey, position: PublicKey, collateralVault: PublicKey, ata: PublicKey, amount: bigint) {
      return instruction('deposit', { amount: integer(amount) }, [meta(owner, false, true), meta(market), meta(position, true), meta(collateralVault, true), meta(ata, true), token]);
    },
    withdraw(owner: PublicKey, market: PublicKey, position: PublicKey, oracle: PublicKey, vaults: readonly PublicKey[], ata: PublicKey, amount: bigint) {
      return instruction('withdraw', { amount: integer(amount) }, [meta(owner, false, true), meta(market, true), meta(position, true), meta(oracle), ...vaults.map((key) => meta(key, true)), meta(ata, true), token]);
    },
    trade(input: { owner: PublicKey; market: PublicKey; position: PublicKey; oracle: PublicKey; vaults: readonly PublicKey[];
      receipt: PublicKey; intent: Uint8Array; buy: boolean; lots: bigint; limitTicks: bigint; expirySlot: bigint; reduceOnly: boolean; maxFee: bigint }) {
      return instruction('place_bounded_residual_order', { args: {
        intent_hash: Array.from(input.intent), side: input.buy ? { Bid: {} } : { Ask: {} }, base_lots: integer(input.lots),
        limit_price_in_ticks: integer(input.limitTicks), last_valid_slot: integer(input.expirySlot), reduce_only: input.reduceOnly,
        maximum_fee_atoms: integer(input.maxFee),
      } }, [meta(input.owner, true, true), meta(input.market, true), meta(input.position, true), meta(input.oracle),
        ...input.vaults.map((key) => meta(key, true)), meta(input.receipt, true), token, system]);
    },
    readReceipt(data: Buffer, owner: PublicKey, market: PublicKey, position: PublicKey, intent: Uint8Array) {
      const row = coder.accounts.decode('NettingResidualReceipt', data);
      if (row.version !== 1 || !row.authority.equals(owner) || !row.market.equals(market) || !row.position.equals(position)
        || !Buffer.from(row.intent_hash).equals(Buffer.from(intent))) throw new Error('Trade receipt identity mismatch');
      return { lots: row.base_lots.toString(), fillPricePerLot: row.fill_price_per_lot.toString(), feeAtoms: row.fee_atoms.toString(),
        positionLots: row.post_base_lots.toString(), marginAtoms: row.post_collateral_atoms.toString(), slot: row.execution_slot.toString() };
    },
  };
}
