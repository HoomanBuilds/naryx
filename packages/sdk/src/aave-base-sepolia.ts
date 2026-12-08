import { encodeFunctionData, erc20Abi, parseAbi, type Address } from 'viem';

export const AAVE_BASE_SEPOLIA = {
  chainId: 84532,
  provider: '0xE4C23309117Aa30342BFaae6c95c6478e0A4Ad00',
  pool: '0x8bAB6d1b75f19e9eD9fCe8b9BD338844fF79aE27',
  dataProvider: '0xBc9f5b7E248451CdD7cA54e717a2BFe1F32b566b',
  weth: '0x4200000000000000000000000000000000000006',
  usdc: '0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f',
  aWeth: '0x73a5bB60b0B0fc35710DDc0ea9c407031E31Bdbb',
  debtUsdc: '0xFB3e85601b7fEb3691bbb8779Ef0E1069E347204',
} as const;

export const AAVE_PROVIDER_ABI = parseAbi(['function getPool() view returns (address)']);
export const AAVE_RESERVE_ABI = parseAbi(['function getReserveTokensAddresses(address asset) view returns (address aTokenAddress, address stableDebtTokenAddress, address variableDebtTokenAddress)']);
export const AAVE_POOL_ABI = parseAbi([
  'function getUserAccountData(address user) view returns (uint256 collateralBase, uint256 debtBase, uint256 availableBorrowsBase, uint256 liquidationThreshold, uint256 ltv, uint256 healthFactor)',
  'function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)',
  'function borrow(address asset, uint256 amount, uint256 interestRateMode, uint16 referralCode, address onBehalfOf)',
  'function repay(address asset, uint256 amount, uint256 interestRateMode, address onBehalfOf) returns (uint256)',
  'function withdraw(address asset, uint256 amount, address to) returns (uint256)',
]);

export const AAVE_TRANSITION_ABI = parseAbi([
  'function execute((uint128 repayAtoms,uint128 releaseAtoms,uint128 minimumCashAtoms,uint128 minimumSuppliedAtoms,uint128 maximumDebtAtoms,uint128 minimumHealth,uint64 deadline) limits)',
  'event TransitionSettled(address indexed owner, uint256 repaid, uint256 released, uint256 cashAfter, uint256 suppliedAfter, uint256 variableDebtAfter, uint256 healthAfter)',
]);

export type AaveTransitionLimits = {
  repayAtoms: bigint;
  releaseAtoms: bigint;
  minimumCashAtoms: bigint;
  minimumSuppliedAtoms: bigint;
  maximumDebtAtoms: bigint;
  minimumHealth: bigint;
  deadline: bigint;
};

export function aaveTransitionTransaction(to: Address, limits: AaveTransitionLimits) {
  if (Object.values(limits).some((value) => value < 0n || value >= (1n << 128n)) || limits.deadline >= (1n << 64n)
    || limits.repayAtoms === 0n || limits.minimumHealth < 10n ** 18n) throw new Error('Invalid Aave transition limits.');
  return { to, data: encodeFunctionData({ abi: AAVE_TRANSITION_ABI, functionName: 'execute', args: [limits] }), value: '0' } as const;
}

export type AaveSepoliaAction = 'supply' | 'borrow' | 'repay' | 'withdraw';

export function aaveSepoliaLoanTransaction(action: AaveSepoliaAction, owner: Address, amount: bigint, approve: boolean) {
  if (amount <= 0n || amount >= 1n << 128n) throw new Error('Amount is outside the supported range.');
  const market = AAVE_BASE_SEPOLIA;
  if (approve) {
    if (action !== 'supply' && action !== 'repay') throw new Error('This action does not require an allowance.');
    return { to: action === 'supply' ? market.weth : market.usdc,
      data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [market.pool, amount] }), value: '0' } as const;
  }
  const data = action === 'supply' ? encodeFunctionData({ abi: AAVE_POOL_ABI, functionName: 'supply', args: [market.weth, amount, owner, 0] })
    : action === 'borrow' ? encodeFunctionData({ abi: AAVE_POOL_ABI, functionName: 'borrow', args: [market.usdc, amount, 2n, 0, owner] })
      : action === 'repay' ? encodeFunctionData({ abi: AAVE_POOL_ABI, functionName: 'repay', args: [market.usdc, amount, 2n, owner] })
        : encodeFunctionData({ abi: AAVE_POOL_ABI, functionName: 'withdraw', args: [market.weth, amount, owner] });
  return { to: market.pool, data, value: '0' } as const;
}
