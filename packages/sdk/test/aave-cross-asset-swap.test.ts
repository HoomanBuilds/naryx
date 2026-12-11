import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeFunctionData, maxUint256, type Hex } from 'viem';
import { BASE_SEPOLIA_AAVE_USDC_SPOT_V1, BASE_SPOT_ROUTER_ABI, aaveCrossAssetSwapTransaction } from '../src/index.js';

const owner = '0x1111111111111111111111111111111111111111';
const market = BASE_SEPOLIA_AAVE_USDC_SPOT_V1;

test('cross-asset swap sells exact WETH for at least the minimum Aave USDC to the owner before the deadline', () => {
  const tx = aaveCrossAssetSwapTransaction(owner, 10n ** 15n, 2_500_000n, 1_800_000_000n);
  assert.equal(tx.to, market.router);
  assert.equal(tx.value, '0');
  const outer = decodeFunctionData({ abi: BASE_SPOT_ROUTER_ABI, data: tx.data });
  assert.equal(outer.functionName, 'multicall');
  const [deadline, calls] = outer.args as readonly [bigint, readonly Hex[]];
  assert.equal(deadline, 1_800_000_000n);
  assert.equal(calls.length, 1);
  assert.deepEqual(decodeFunctionData({ abi: BASE_SPOT_ROUTER_ABI, data: calls[0]! }), {
    functionName: 'exactInputSingle',
    args: [{
      tokenIn: market.base.address, tokenOut: market.quote.address, fee: market.fee, recipient: owner,
      amountIn: 10n ** 15n, amountOutMinimum: 2_500_000n, sqrtPriceLimitX96: 0n,
    }],
  });
});

test('cross-asset swap refuses zero or negative limits and u256 overflow', () => {
  for (const [amountIn, minOut, deadline] of [
    [0n, 1n, 1n], [1n, 0n, 1n], [1n, 1n, 0n], [-1n, 1n, 1n], [1n, -1n, 1n], [1n, 1n, -1n],
  ] as const) {
    assert.throws(() => aaveCrossAssetSwapTransaction(owner, amountIn, minOut, deadline), /Invalid cross-asset rescue limits/);
  }
  assert.throws(() => aaveCrossAssetSwapTransaction(owner, maxUint256 + 1n, 1n, 1n));
});
