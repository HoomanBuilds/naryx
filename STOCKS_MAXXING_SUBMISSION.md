# Stocks Maxxing submission package

Track: Programmable Stock Markets

## Title

Naryx

## One-line description

Naryx turns a complete multi-leg strategy into one signed, bounded order with quoted execution, recovery, and a verified receipt, extended for Stocks Maxxing with Base-native B20 stock data and Base Sepolia credit tools.

## Submission description

Naryx is an open execution network for complete onchain financial strategies. Onchain venues expose individual orders but do not treat a full strategy as one tradable object: a cash-and-carry, a hedged equity basket, or a debt-repair route is still assembled leg by leg, with the trader absorbing partial fills, unwind risk, and reconciliation work. Naryx makes the strategy itself the primitive. A trader describes one typed package with price bounds, fee caps, collateral limits, and permitted residual exposure. Solvers and makers quote the complete outcome. Contracts enforce package postconditions where legs share one rollback boundary, and explicitly bounded recovery state machines handle venues that settle asynchronously. Every attempt ends in an evidence-graded receipt that distinguishes submitted, completed, recovered, failed, and unresolved outcomes.

For Stocks Maxxing we extended the working terminal into Base's tokenized-stock economy. Markets now discovers Coinbase B20 tokenized stocks through the public Tokenized Stocks API, resolving contract address, underlying ticker, UI multiplier, supply, ISINs, paused features, and NAV reference freshness. A connected wallet can read raw B20 balance, share-equivalent UI balance, and pending corporate-action multiplier updates with signerless Base mainnet calls; no mainnet write is exposed. Cross-market search resolves Base stocks, xStocks, Phoenix perpetuals, Boros funding rates, Derive options, and prediction events into linked instrument details.

On Base Sepolia, Portfolio Credit now includes a guided cross-asset debt rescue. An owner with variable USDC debt can sell wallet WETH or first withdraw supplied WETH collateral, swap it into the Aave USDC reserve asset through a verified Uniswap V3 pool, reconcile the observed transfers, and repay no more than the minimum of swap output, wallet USDC, and current debt. Each step has exact bounds, separate approvals, a fresh Aave read, and a reconciled Repay event. A persisted health-factor alert limit keeps the risk visible. The Portfolio Scenario Lab compares modeled loss with no hedge, after an exposure reduction recomputed through the same stress engine, and with a fresh testnet put quote, netting amounts only when quote currency matches the accounting asset.

Base Builder Code attribution is supported in the centralized EVM send path when configured. The full protocol-types, SDK, API, web typecheck, and production web build pass.

## Why select us

We are extending a live product with real settlement, recovery, receipt, and lifecycle machinery, not prototyping from slides. The new Base surfaces are connected to the normal terminal entry points and use public, verifiable data sources. The work demonstrates the track's core primitives: programmable stock market infrastructure, structured portfolio workflows, financing tools, and credit against tokenized assets.

## Demo recording script (90 seconds)

0-10s Hook: show Markets, select Base (Coinbase B20), search TSLA or NVDA. Say: "Naryx makes a complete stock strategy one signed, bounded order, and now discovers Base B20 stocks natively."

10-30s Discovery: open a Base stock detail. Show B20 contract, multiplier, supply, ISIN, NAV age, paused features, and related events link. Connect wallet and show raw balance, share-equivalent balance, and any pending multiplier. Say NAV is a reference value, not an execution price.

30-55s Cross-market: use Find an instrument across markets for a ticker, show grouped Base stock, perp, option, and event rows with Open links.

55-75s Credit: go to Portfolio > Credit on Base Sepolia. Show health alert, then the cross-asset rescue: choose wallet WETH or supplied WETH, preview the bounded swap, show expected/minimum USDC and debt cap, then the capped repayment step. If a funded wallet is not available, show the reviewed quotes and explain the signing step requires test assets; keep the recording honest.

75-90s Close: show the terminal repo URL and the README demo path. Say: "One order for the whole strategy; Base-native stock data; bounded credit rescue. Naryx."

## Submission checklist

- Public GitHub repo: https://github.com/HoomanBuilds/naryx (work pushed to main)
- Live URL: https://naryx.xyz (deployed landing page; new Stocks Maxxing surfaces are in the public repo and build cleanly)
- Demo video: record with Loom using the script above
- X post: publish with demo, tag @buildonbase
- Form: Programmable Stock Markets track, Build New entry type, no token, partners Base Stonk / Bankr / Clanker
- Deadline: Dec 12, 2026, 23:59 UTC (form text may say Dec 5; verify)
- US users: do not enable or present trading for US users

## Known limitations to state plainly

- No mainnet writes; Base mainnet reads are signerless only.
- Base Sepolia flows use test assets.
- Ondo requires an issuer API key; PREDICT flows need a funded Devnet wallet.
- Combined Aave transition and production deployment are excluded by instruction.
- The deployed URL currently serves the earlier landing page; redeploy the verified build before recording if the new screens must appear in the demo.
