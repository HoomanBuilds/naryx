import { parseAbi } from 'viem';

export const STOCK_SIDE = { long: 0, short: 1 } as const;
export const STOCK_POSITION_STATUS = ['None', 'Open', 'Closed', 'Liquidated'] as const;
export const COVER_OUTCOME = ['Pending', 'Touched', 'Not touched', 'Void'] as const;

export const TEST_USDC_ABI = parseAbi([
  'function mint(address recipient, uint256 amount)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function balanceOf(address account) view returns (uint256)',
]);

export const STOCK_RELAY_ABI = parseAbi([
  'function peek(bytes32 symbol) view returns (uint256 priceE8, uint256 publishTime)',
  'function extremes(bytes32 symbol, uint256 fromHour, uint256 toHour) view returns (uint256 lowE8, uint256 highE8, uint256 posts)',
]);

export const STOCK_ISSUER_ABI = parseAbi([
  'function buy(bytes32 symbol, uint256 usdcIn, uint256 minTokensOut, address recipient) returns (uint256 tokensOut)',
  'function sell(bytes32 symbol, uint256 tokensIn, uint256 minUsdcOut, address recipient) returns (uint256 usdcOut)',
  'function quoteBuy(bytes32 symbol, uint256 usdcIn) view returns (uint256 tokensOut, uint256 markE8, uint256 spreadBps)',
  'function quoteSell(bytes32 symbol, uint256 tokensIn) view returns (uint256 usdcOut, uint256 markE8, uint256 spreadBps)',
  'function currentSpreadBps(bytes32 symbol) view returns (uint256)',
  'function requiredReserve(bytes32 symbol) view returns (uint256)',
  'function tokenOf(bytes32 symbol) view returns (address)',
  'function symbols() view returns (bytes32[])',
]);

export const STOCK_TOKEN_ABI = parseAbi([
  'function balanceOf(address account) view returns (uint256)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function totalSupply() view returns (uint256)',
]);

export const STOCK_PERP_ABI = parseAbi([
  'struct MarketConfig { uint32 maxLeverageBps; uint16 maintenanceBps; uint16 takerFeeBps; uint32 maxProfitBps; uint32 maxPriceAgeSeconds; bool paused; uint128 openInterestCapAtoms; }',
  'struct Market { MarketConfig config; bool listed; uint128 openInterestAtoms; }',
  'struct Position { address owner; address delegate; bytes32 symbol; uint8 side; uint8 status; uint16 maintenanceBps; uint16 takerFeeBps; uint64 openedAt; uint128 margin; uint128 notional; uint128 entryPriceE8; uint128 maxProfit; uint128 payout; }',
  'function open(bytes32 symbol, uint8 side, uint256 marginAtoms, uint256 leverageBps, address owner, address delegate) returns (uint256 positionId)',
  'function close(uint256 positionId) returns (uint256 payout)',
  'function liquidate(uint256 positionId) returns (uint256 payout)',
  'function openFee(bytes32 symbol, uint256 marginAtoms, uint256 leverageBps) view returns (uint256)',
  'function getPosition(uint256 positionId) view returns (Position)',
  'function getMarket(bytes32 symbol) view returns (Market)',
  'function positionCount(address owner) view returns (uint256)',
  'function positionsOf(address owner, uint256 offset, uint256 limit) view returns (uint256[] ids)',
  'function payoutAt(uint256 positionId, uint256 priceE8) view returns (uint256)',
  'function isLiquidatable(uint256 positionId, uint256 priceE8) view returns (bool)',
  'function liquidationPrice(uint256 positionId) view returns (uint256)',
  'function liquidationPriceAt(uint256 margin, uint256 notional, uint256 entryE8, uint256 maintenanceBps, uint8 side) pure returns (uint256)',
  'function freeLiquidity() view returns (uint256)',
]);

export const COVER_QUOTE_COMPONENTS = 'address buyer, bytes32 symbol, uint64 startHour, uint64 endHour, uint8 direction, uint64 levelE8, uint128 payoutAtoms, uint128 premiumAtoms, uint64 expiry, uint256 nonce';

export const TOUCH_COVER_ABI = parseAbi([
  `struct Quote { ${COVER_QUOTE_COMPONENTS.replaceAll(', ', '; ')}; }`,
  'struct Window { bytes32 symbol; uint64 startHour; uint64 endHour; uint8 direction; uint64 levelE8; uint8 outcome; bool exists; }',
  'struct Cover { bytes32 windowId; address owner; address underwriter; uint128 payoutAtoms; uint128 premiumAtoms; bool claimed; }',
  'function purchase(Quote quote, bytes signature) returns (uint256 coverId, bytes32 windowId)',
  'function resolve(bytes32 windowId) returns (uint8 outcome)',
  'function claim(uint256 coverId) returns (uint256 amount)',
  'function claimable(uint256 coverId) view returns (uint256)',
  'function getCover(uint256 coverId) view returns (Cover)',
  'function getWindow(bytes32 windowId) view returns (Window)',
  'function coverCount(address owner) view returns (uint256)',
  'function coversOf(address owner, uint256 offset, uint256 limit) view returns (uint256[] ids)',
  'function resolutionGraceSeconds() view returns (uint32)',
]);

export const REFUND_ROUTER_ABI = parseAbi([
  `struct Quote { ${COVER_QUOTE_COMPONENTS.replaceAll(', ', '; ')}; }`,
  'function openRefunded(bytes32 symbol, uint8 side, uint256 marginAtoms, uint256 leverageBps, Quote quote, bytes signature, uint256 maxLossAtoms) returns (uint256 positionId, uint256 coverId)',
  'function protectPosition(uint256 positionId, Quote quote, bytes signature) returns (uint256 coverId)',
  'function coversOfPosition(uint256 positionId) view returns (uint256[])',
]);

export const STOCK_VAULT_ABI = parseAbi([
  'struct Loan { address borrower; uint256 positionId; uint256 pledgedShares; uint256 principal; bool open; }',
  'struct Nav { uint256 tokenValue; uint256 buffer; uint256 locked; uint256 hedgeValue; uint256 loans; uint256 total; uint256 markE8; }',
  'event MarginOpened(uint256 indexed loanId, address indexed borrower, uint256 indexed positionId, uint256 pledgedShares, uint256 principalAtoms)',
  'function deposit(uint256 tokenAmount, uint256 minShares) returns (uint256 shares)',
  'function withdraw(uint256 shares, uint256 minValue) returns (uint256 tokensOut, uint256 usdcOut)',
  'function marginOpen(uint256 pledgedShares, uint8 side, uint256 leverageBps) returns (uint256 loanId)',
  'function marginClose(uint256 loanId)',
  'function marginSettle(uint256 loanId)',
  'function navBreakdown() view returns (Nav)',
  'function claimOf(address holder) view returns (uint256)',
  'function nextLoanId() view returns (uint256)',
  'function getLoan(uint256 loanId) view returns (Loan)',
  'function sharesOf(address holder) view returns (uint256)',
  'function pledgedOf(address holder) view returns (uint256)',
  'function totalShares() view returns (uint256)',
  'function ltvBps() view returns (uint256)',
  'function depositCapAtoms() view returns (uint256)',
  'function hedgePositionId() view returns (uint256)',
  'function badDebtAtoms() view returns (uint256)',
]);

export const STOCK_VAULT_REGISTRY_ABI = parseAbi([
  'function vaultOf(bytes32 symbol) view returns (address)',
  'function symbols() view returns (bytes32[])',
]);

export interface StockDeployment {
  readonly chainId: number;
  readonly usdc: `0x${string}`;
  readonly relay: `0x${string}`;
  readonly issuer: `0x${string}`;
  readonly perp: `0x${string}`;
  readonly cover: `0x${string}`;
  readonly router: `0x${string}`;
  readonly vaultRegistry?: `0x${string}`;
  readonly tickers: readonly string[];
}
