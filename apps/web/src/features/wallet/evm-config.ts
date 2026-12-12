import { createConfig, http, injected } from "wagmi";
import { getPublicClient } from "wagmi/actions";
import { arbitrumSepolia, baseSepolia, foundry } from "viem/chains";

/**
 * EVM wallets for Base, Arbitrum, and Hyperliquid. Only the two public testnets and a local development chain are
 * configured, so a wallet can never be asked to switch to, or sign for, a mainnet chain from this app.
 * EIP-6963 discovery lists every installed wallet (MetaMask, Rabby, Coinbase, Phantom EVM...)
 * as its own connector instead of whichever one won the race for `window.ethereum`; the plain
 * injected connector remains as a fallback for wallets that only expose `window.ethereum`.
 */
export const evmConfig = createConfig({
  chains: [baseSepolia, arbitrumSepolia, foundry],
  connectors: [injected({ shimDisconnect: true })],
  multiInjectedProviderDiscovery: true,
  // Dedicated RPC endpoints when configured; the chains' public endpoints otherwise.
  transports: {
    [baseSepolia.id]: http(process.env.NEXT_PUBLIC_BASE_SEPOLIA_RPC_URL || undefined),
    [arbitrumSepolia.id]: http(process.env.NEXT_PUBLIC_ARBITRUM_SEPOLIA_RPC_URL || undefined),
    [foundry.id]: http(process.env.NEXT_PUBLIC_NARYX_LOCAL_RPC_URL || undefined),
  },
  ssr: true,
});

export const EVM_CHAINS = {
  base: baseSepolia,
  arbitrum: arbitrumSepolia,
  /** The tokenized stock desk: a local development chain when configured, Base Sepolia otherwise. */
  stocks: process.env.NEXT_PUBLIC_NARYX_STOCKS_CHAIN_ID === String(foundry.id) ? foundry : baseSepolia,
} as const;

/** A venue domain the trading terminal routes to. */
export type EvmDomain = Exclude<keyof typeof EVM_CHAINS, "stocks">;
/** Any chain the wallet session can sign on, including the stock desk. */
export type WalletDomain = keyof typeof EVM_CHAINS;

export function baseSepoliaReadClient(config: typeof evmConfig) {
  return getPublicClient(config, { chainId: baseSepolia.id });
}

export type BaseSepoliaReadClient = NonNullable<ReturnType<typeof baseSepoliaReadClient>>;

declare module "wagmi" {
  interface Register {
    config: typeof evmConfig;
  }
}
