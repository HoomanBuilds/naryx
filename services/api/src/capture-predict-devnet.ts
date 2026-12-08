import { readFileSync } from 'node:fs';
import { capturePredictDevnetManifest } from '@naryx/adapter-solana';
import { parsePredictMarketSelection } from './predict-devnet-workspace.js';

const rpcUrl = process.env.NARYX_SOLANA_DEVNET_RPC_URL;
const selection = process.argv[2];
if (!rpcUrl || !selection || process.argv.length !== 3) {
  throw new Error('Set NARYX_SOLANA_DEVNET_RPC_URL and pass one JSON market selection file');
}

const markets = parsePredictMarketSelection(JSON.parse(readFileSync(selection, 'utf8')));
const manifest = await capturePredictDevnetManifest(rpcUrl, markets);
process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
