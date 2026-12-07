import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Horizon, Networks, Keypair, Asset } from '@stellar/stellar-sdk';

const here = dirname(fileURLToPath(import.meta.url));
export const PKG_ROOT = resolve(here, '..');
export const ENV_PATH = resolve(PKG_ROOT, '.env');

/**
 * Minimal .env reader. We do not use dotenv's side-effecting config() so that
 * callers can also read/rewrite the file (scripts/setup.js does).
 */
export function readEnvFile(path = ENV_PATH) {
  if (!existsSync(path)) return {};
  const out = {};
  for (const rawLine of readFileSync(path, 'utf8').split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

/** Process env wins over .env, so CI can override without touching the file. */
export function env(key, fallback = undefined) {
  const fileEnv = readEnvFile();
  const v = process.env[key] ?? fileEnv[key];
  return v === undefined || v === '' ? fallback : v;
}

export const HORIZON_URL = () =>
  env('HORIZON_URL', 'https://horizon-testnet.stellar.org');
export const NETWORK_PASSPHRASE = () =>
  env('NETWORK_PASSPHRASE', Networks.TESTNET);
export const FRIENDBOT_URL = () =>
  env('FRIENDBOT_URL', 'https://friendbot.stellar.org');
export const CLAIM_BASE_URL = () =>
  env('CLAIM_BASE_URL', 'https://courier.local/claim');

/** Horizon client. allowHttp only for a local quickstart container. */
export function server() {
  const url = HORIZON_URL();
  return new Horizon.Server(url, { allowHttp: url.startsWith('http://') });
}

export function relayerKeypair() {
  const s = env('RELAYER_SECRET');
  if (!s) throw new Error('RELAYER_SECRET missing. Run: npm run setup');
  return Keypair.fromSecret(s);
}

export function senderKeypair() {
  const s = env('SENDER_SECRET');
  if (!s) throw new Error('SENDER_SECRET missing. Run: npm run setup');
  return Keypair.fromSecret(s);
}

/**
 * Resolve an asset from (assetCode, assetIssuer). Both absent => native XLM.
 */
export function resolveAsset(assetCode, assetIssuer) {
  if (!assetCode || assetCode === 'XLM' || assetCode === 'native') {
    if (assetIssuer) return new Asset(assetCode, assetIssuer);
    return Asset.native();
  }
  if (!assetIssuer) {
    throw new Error(`assetIssuer is required for non-native asset ${assetCode}`);
  }
  return new Asset(assetCode, assetIssuer);
}

export function assetLabel(asset) {
  return asset.isNative() ? 'XLM (native)' : `${asset.getCode()}:${asset.getIssuer()}`;
}
