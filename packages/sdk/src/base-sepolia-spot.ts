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

export type BaseSpotSide = 'buy' | 'sell';

export function baseSepoliaSpotAssets(side: BaseSpotSide) {
  const { base, quote } = BASE_SEPOLIA_SPOT_V1;
  return side === 'buy' ? { input: quote, output: base } : { input: base, output: quote };
}

export function baseSepoliaSpotTransaction(owner: Address, side: BaseSpotSide, amountIn: bigint, minOut: bigint, deadline: bigint) {
  if (amountIn <= 0n || minOut <= 0n || deadline <= 0n) throw new Error('Invalid spot swap limits.');
  const { input, output } = baseSepoliaSpotAssets(side);
  const market = BASE_SEPOLIA_SPOT_V1;
  const swap = encodeFunctionData({ abi: BASE_SPOT_ROUTER_ABI, functionName: 'exactInputSingle', args: [{
    tokenIn: input.address, tokenOut: output.address, fee: market.fee, recipient: owner,
    amountIn, amountOutMinimum: minOut, sqrtPriceLimitX96: 0n,
  }] });
  return { to: market.router, data: encodeFunctionData({ abi: BASE_SPOT_ROUTER_ABI, functionName: 'multicall', args: [deadline, [swap]] }), value: '0' } as const;
}
