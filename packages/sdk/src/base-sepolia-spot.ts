import { encodeFunctionData, parseAbi, type Address } from 'viem';

export const BASE_SEPOLIA_SPOT_V1 = {
  chainId: 84532,
  base: { address: '0x4200000000000000000000000000000000000006', codeHash: '0x83f731a17e6c0cdd04bc6f60b15d3e789e215b71403087b84b48650a1e5cbb21', decimals: 18, symbol: 'WETH' },
  quote: { address: '0x097d34F44cB3eE73E1BAE8AA29ab56a84d1d373e', codeHash: '0x95cd4d1d17b996c5bb5c39a252badace05a87b1b02cbbc70be7e1c1931d3b3f1', decimals: 6, symbol: 'Naryx test USDC' },
  factory: { address: '0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24', codeHash: '0x02ee6e36873eea6fbb674a23d53b735646f12dc84efa08eac17872fe2fad9d06' },
  pool: { address: '0x3E794c07ba683282EDe97245a296387967eFD4ee', codeHash: '0xbd1dce5d2b5c41f335ce8ada837d68968e2e1fcbae6cb74e2e2a8082af5d682c' },
  quoter: { address: '0xC5290058841028F1614F3A6F0F5816cAd0df5E27', codeHash: '0x156c129c09f1c7abd7be44016fc679cd622ca2018484cee6806c213c1f8236b3' },
  router: '0x94cC0AaC535CCDB3C01d6787D6413C739ae12bc4',
  fee: 500,
} as const;

export const ARBITRUM_SEPOLIA_SPOT_V1 = {
  chainId: 421614,
  base: { address: '0x980B62Da83eFf3D4576C647993b0c1D7faf17c73', codeHash: '0x8a1593d032307ff2286c334c968d0828ef480e1aac8457db3aa1b56d571e4336', decimals: 18, symbol: 'WETH' },
  quote: { address: '0x3253a335E7bFfB4790Aa4C25C4250d206E9b9773', codeHash: '0xc22e72f1cdc6eed404a4b7a88c92e1023a12a47c6d9b3b81baf770fe98ea5550', decimals: 6, symbol: 'USDC.SG' },
  factory: { address: '0x248AB79Bbb9bC29bB72f7Cd42F17e054Fc40188e', codeHash: '0x7e1ac1f0ac9876f7cb5d557153766c07f30efed60f4ad7f14ba34bdd27031124' },
  pool: { address: '0xf72b5dE85C8ad701081A4295DBFAa6527f61E203', codeHash: '0xf5dd890a51c9c38fc5a2a73bf553269606be090b2492164f18e3d966a67920d6' },
  quoter: { address: '0x2779a0CC1c3e0E44D2542EC3e79e3864Ae93Ef0B', codeHash: '0xb906edfeaf29492e10fc571af73ce1baa5ae85accc925f8c5037808d6202ba0e' },
  router: '0x101F443B4d1b059569D643917553c771E1b9663E',
  routerCodeHash: '0xb7f0bed5258473e73513f604660efed135a05124470796b6b9fec9ca12e22367',
  fee: 100,
} as const;

export const BASE_SPOT_FACTORY_ABI = parseAbi(['function getPool(address tokenA, address tokenB, uint24 fee) view returns (address)']);
export const BASE_SPOT_ROUTER_ABI = parseAbi([
  'function factory() view returns (address)',
  'function WETH9() view returns (address)',
  'function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountOut)',
  'function multicall(uint256 deadline, bytes[] data) payable returns (bytes[] results)',
]);
export const BASE_SPOT_QUOTER_ABI = parseAbi([
  'function quoteExactInputSingle((address tokenIn,address tokenOut,uint256 amountIn,uint24 fee,uint160 sqrtPriceLimitX96) params) view returns (uint256 amountOut,uint160 sqrtPriceX96After,uint32 initializedTicksCrossed,uint256 gasEstimate)',
]);

export const BASE_SEPOLIA_AAVE_USDC_SPOT_V1 = {
  chainId: 84532,
  base: BASE_SEPOLIA_SPOT_V1.base,
  quote: { address: '0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f', decimals: 6, symbol: 'USDC' },
  factory: BASE_SEPOLIA_SPOT_V1.factory,
  pool: '0x068e0df9dfcce57df2c2b60bdb2318ce49a07a31',
  quoter: BASE_SEPOLIA_SPOT_V1.quoter,
  router: BASE_SEPOLIA_SPOT_V1.router,
  fee: 100,
} as const;

export const BASE_SPOT_POOL_ABI = parseAbi([
  'function token0() view returns (address)',
  'function token1() view returns (address)',
  'function liquidity() view returns (uint128)',
]);

export type BaseSpotSide = 'buy' | 'sell';
export type TestnetSpotMarket = typeof BASE_SEPOLIA_SPOT_V1 | typeof ARBITRUM_SEPOLIA_SPOT_V1;

export function testnetSpotAssets<Market extends TestnetSpotMarket>(market: Market, side: BaseSpotSide):
  { input: Market['quote']; output: Market['base'] } | { input: Market['base']; output: Market['quote'] } {
  const { base, quote } = market;
  return side === 'buy' ? { input: quote, output: base } : { input: base, output: quote };
}

export function testnetSpotTransaction<Market extends TestnetSpotMarket>(market: Market, owner: Address, side: BaseSpotSide,
  amountIn: bigint, minOut: bigint, deadline: bigint): { readonly to: Market['router']; readonly data: `0x${string}`; readonly value: '0' } {
  if (amountIn <= 0n || minOut <= 0n || deadline <= 0n) throw new Error('Invalid spot swap limits.');
  const { input, output } = testnetSpotAssets(market, side);
  const swap = encodeFunctionData({ abi: BASE_SPOT_ROUTER_ABI, functionName: 'exactInputSingle', args: [{
    tokenIn: input.address, tokenOut: output.address, fee: market.fee, recipient: owner,
    amountIn, amountOutMinimum: minOut, sqrtPriceLimitX96: 0n,
  }] });
  return { to: market.router, data: encodeFunctionData({ abi: BASE_SPOT_ROUTER_ABI, functionName: 'multicall', args: [deadline, [swap]] }), value: '0' } as const;
}

export function baseSepoliaSpotAssets(side: BaseSpotSide) {
  return testnetSpotAssets(BASE_SEPOLIA_SPOT_V1, side);
}

export function baseSepoliaSpotTransaction(owner: Address, side: BaseSpotSide, amountIn: bigint, minOut: bigint, deadline: bigint) {
  return testnetSpotTransaction(BASE_SEPOLIA_SPOT_V1, owner, side, amountIn, minOut, deadline);
}

export function aaveCrossAssetSwapTransaction(owner: Address, amountIn: bigint, minOut: bigint, deadline: bigint) {
  if (amountIn <= 0n || minOut <= 0n || deadline <= 0n) throw new Error('Invalid cross-asset rescue limits.');
  const market = BASE_SEPOLIA_AAVE_USDC_SPOT_V1;
  const swap = encodeFunctionData({ abi: BASE_SPOT_ROUTER_ABI, functionName: 'exactInputSingle', args: [{
    tokenIn: market.base.address, tokenOut: market.quote.address, fee: market.fee, recipient: owner,
    amountIn, amountOutMinimum: minOut, sqrtPriceLimitX96: 0n,
  }] });
  return { to: market.router, data: encodeFunctionData({ abi: BASE_SPOT_ROUTER_ABI, functionName: 'multicall', args: [deadline, [swap]] }), value: '0' } as const;
}
