import "server-only";

import { Keypair, Networks } from "@stellar/stellar-sdk";

/**
 * Server-side configuration. Every value is read from `process.env` with **no
 * `NEXT_PUBLIC_` prefix anywhere in this file**, which is what keeps the
 * relayer secret out of the browser bundle: Next.js only inlines variables
 * that carry that prefix, and nothing here has it.
 *
 * `import "server-only"` at the top turns an accidental client import into a
 * build error rather than a leaked key.
 *
 * See `.env.example` for the full list and the deployment notes in README.md.
 */

function str(key: string, fallback?: string): string {
  const v = process.env[key];
  if (v === undefined || v.trim() === "") {
    if (fallback !== undefined) return fallback;
    throw new ConfigError(`${key} is not set`);
  }
  return v.trim();
}

function num(key: string, fallback: number): number {
  const v = process.env[key];
  if (v === undefined || v.trim() === "") return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new ConfigError(`${key} must be a number`);
  return n;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export const HORIZON_URL = () =>
  str("STELLAR_HORIZON_URL", "https://horizon-testnet.stellar.org").replace(
    /\/$/,
    "",
  );

export const NETWORK_PASSPHRASE = () =>
  str("STELLAR_NETWORK_PASSPHRASE", Networks.TESTNET);

/** Max fee authorised per operation, in stroops. The ledger charges the
 *  network minimum (100) unless there is surge pricing. */
export const FEE_PER_OP = () => String(num("STELLAR_FEE_PER_OP", 1000));

/** Ceiling the engine will escalate that cap to when a submission comes back
 *  `tx_insufficient_fee`. 20,000 stroops is 0.002 XLM per operation: enough to
 *  clear any surge the network has actually seen, small enough that a bug
 *  cannot drain the float through fees alone. */
export const FEE_CAP_PER_OP = () => num("STELLAR_FEE_CAP_PER_OP", 20_000);

/**
 * How long any single Horizon request may take before the client gives up.
 *
 * The SDK's default is 0, which means "wait forever" — on a serverless
 * function that turns one hung Horizon into a request that burns the whole
 * execution window and then dies without a usable error. 20 seconds is
 * comfortably above a 5-second ledger close plus Horizon's own wait on a
 * submission, and comfortably below the function limit.
 *
 * A submission that trips this timeout is resolved by hash, not retried
 * blindly: see retry.ts.
 */
export const HORIZON_TIMEOUT_MS = () => num("STELLAR_HORIZON_TIMEOUT_MS", 20_000);

/** Total submission attempts, including the first. Three gets through a
 *  sequence-number collision and a fee surge without risking the clock. */
export const SUBMIT_ATTEMPTS = () => Math.max(1, num("STELLAR_SUBMIT_ATTEMPTS", 3));

/**
 * How long a request will queue for its turn on a Courier account before being
 * told to come back.
 *
 * Courier has one sender and one relayer, and the ledger takes one transaction
 * per account per ledger, so concurrent requests are served one at a time (see
 * server/sequence.ts). At roughly a ledger each, 30 seconds is about six turns
 * — a QR code in front of a room, which is what this is for — and still inside
 * a serverless execution window.
 */
export const SEQUENCE_WAIT_MS = () => num("STELLAR_SEQUENCE_WAIT_MS", 30_000);

/**
 * Channel accounts: comma-separated secrets, or empty.
 *
 * A channel is the source account of the envelope — it supplies the sequence
 * number and pays the fee — while the operations inside stay sourced from the
 * sender and the relayer. Each channel is therefore one more transaction that
 * fits in a ledger, and it holds nothing but fee money. See server/channels.ts.
 *
 * Empty is a supported configuration and the default: submissions then queue
 * on the funded account, exactly as they did before channels existed. Mint
 * them with `npm run setup:channels`.
 *
 * As hot as the relayer key and worth a fraction of it. Rotate freely.
 */
export const CHANNEL_SECRETS = () => str("STELLAR_CHANNEL_SECRETS", "");

/** Signs every redemption and sponsors every recipient reserve. Hot wallet. */
export function relayerKeypair(): Keypair {
  return Keypair.fromSecret(str("STELLAR_RELAYER_SECRET"));
}

/** Holds the float that is actually sent, and is the reclaim destination. */
export function senderKeypair(): Keypair {
  return Keypair.fromSecret(str("STELLAR_SENDER_SECRET"));
}

/** Largest single claim the public /api/claims endpoint will create, in XLM.
 *  This endpoint spends real float with no authentication, so it is capped. */
export const MAX_SEND_XLM = () => num("COURIER_MAX_SEND_XLM", 100);

/** Refuse to create new claims once the sender's spendable XLM drops here.
 *  The hard backstop under the faucet's rate limits. */
export const MIN_SENDER_FLOAT_XLM = () => num("COURIER_MIN_FLOAT_XLM", 25);

// ── faucet ─────────────────────────────────────────────────────────────────

export const FAUCET_AMOUNT_XLM = () => num("FAUCET_AMOUNT_XLM", 3);
export const FAUCET_EXPIRES_HOURS = () => num("FAUCET_EXPIRES_HOURS", 24);

/**
 * Per-IP, and deliberately not 1 or 2.
 *
 * The faucet's whole purpose is a QR code on a slide, and a room full of
 * people at a demo day shares one NAT address. A tight per-IP cap would hand
 * out two claims and then tell the rest of the audience to come back tomorrow,
 * which is the opposite of the demo. The global cap and the float floor are
 * what actually bound the burn; this one is here to stop a single scripted
 * loop, not to ration a venue.
 */
export const FAUCET_PER_IP_PER_DAY = () => num("FAUCET_PER_IP_PER_DAY", 10);
export const FAUCET_GLOBAL_PER_DAY = () => num("FAUCET_GLOBAL_PER_DAY", 200);

/** Per-IP cap on the ordinary send endpoint, which also spends float. */
export const SEND_PER_IP_PER_HOUR = () => num("COURIER_SEND_PER_IP_PER_HOUR", 10);

/** True when we are talking to a test network, which is the only configuration
 *  this build is meant for. Used to label the UI honestly. */
export const IS_TESTNET = () =>
  NETWORK_PASSPHRASE() !== Networks.PUBLIC;
