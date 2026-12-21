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

/**
 * Which network, as one word: `public` or `testnet`.
 *
 * This is the only place the network is chosen, and everything else is derived
 * from it, because the alternative is a class of bug that cannot be allowed
 * near real money. When the passphrase and the Horizon URL were independent
 * settings, changing one and forgetting the other gave you a build that signs
 * envelopes valid on mainnet and submits them to a testnet operator — a
 * correctly signed, replayable mainnet transaction handed to a stranger.
 * Deriving both from one word means that state cannot be configured.
 *
 * Defaults to mainnet, because that is what this product is. Testnet is opt-in
 * and exists for local development and `npm run e2e`, which prove a change end
 * to end without real money; a deployment that wants it says so in writing.
 */
export type StellarNetwork = "public" | "testnet";

export const NETWORK = (): StellarNetwork => {
  const raw = str("STELLAR_NETWORK", "public").trim().toLowerCase();
  if (raw === "public" || raw === "mainnet" || raw === "pubnet") return "public";
  if (raw === "testnet" || raw === "test") return "testnet";
  throw new ConfigError(
    `STELLAR_NETWORK must be "public" or "testnet", not ${JSON.stringify(raw)}.`,
  );
};

export const IS_MAINNET = () => NETWORK() === "public";

export const NETWORK_PASSPHRASE = () =>
  IS_MAINNET() ? Networks.PUBLIC : Networks.TESTNET;

/** Horizon for the chosen network. Overridable, because SDF's public instance
 *  carries no production guarantee: it keeps one year of history and its rate
 *  limit is operator-controlled and unpublished. Point this at your own. */
export const HORIZON_URL = () => {
  const fallback = IS_MAINNET()
    ? "https://horizon.stellar.org"
    : "https://horizon-testnet.stellar.org";
  const url = str("STELLAR_HORIZON_URL", fallback).replace(/\/$/, "");
  if (IS_MAINNET() && url.startsWith("http://")) {
    throw new ConfigError(
      "Refusing a plaintext http:// Horizon on mainnet: signed envelopes that " +
        "spend real funds would travel unencrypted. Use https://.",
    );
  }
  return url;
};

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

/**
 * The ceiling on a single claim, in XLM. Not configurable upward.
 *
 * `COURIER_MAX_SEND_XLM` can lower this and nothing can raise it: the number
 * below is compiled in, so a bad environment variable cannot turn one link
 * into an unbounded one.
 */
export const SEND_CEILING_XLM = 100_000;

/**
 * Largest single claim /api/claims will build, in XLM.
 *
 * READ THIS BEFORE RAISING THE CEILING ABOVE. The endpoint is
 * unauthenticated, and a claim link is protected by its passphrase alone: six
 * words from a 512-word list, nine bits each, fifty-four bits in total. The
 * link half is the scrypt *salt*, not password material, so its 256 bits do
 * not add to the guessed quantity — anyone holding a forwarded link faces a
 * 2^54 search at 64 MiB and a few hundred milliseconds a guess, which is
 * millions of GPU-years and is not an attack anybody runs for one link.
 *
 * It was four words and thirty-six bits while the cap was five XLM, and at
 * five XLM that was the right trade: thirty-six bits is roughly a thousand
 * GPU-hours, a few hundred dollars, which is a loss nobody funds to win five
 * XLM. A hundred thousand XLM is not that, so the passphrase moved with the
 * cap (PASSPHRASE_WORDS in derive.ts). These two numbers move together or not
 * at all. If the ceiling ever rises again, widen the passphrase first.
 */
export const MAX_SEND_XLM = () =>
  Math.min(SEND_CEILING_XLM, num("COURIER_MAX_SEND_XLM", SEND_CEILING_XLM));

/**
 * Stop opening new claims once the relayer's spendable XLM falls to this.
 *
 * The arithmetic check in `prepareSend` only asks whether the relayer can
 * afford *this* claim: its reserve now, and the recipient's account reserve if
 * it is collected. That is not enough on its own, because every claim already
 * outstanding has a collection still to pay for. This floor is the margin kept
 * for those — a relayer that spends down to the last reserve has claims it can
 * no longer redeem, and a recipient who cannot collect is the one failure this
 * product must not have.
 *
 * Denominated in spendable XLM, which is balance minus what the relayer's own
 * sponsorships have already locked. See `floatOf` in server/stellar.ts.
 */
export const MIN_RELAYER_FLOAT_XLM = () => num("COURIER_MIN_FLOAT_XLM", 25);

/**
 * There is no daily budget any more, and this note is here so nobody adds one
 * back by reflex.
 *
 * A budget made sense while Courier held the float: the money at risk was the
 * operator's, and the cap was measured off the sender account's own ledger
 * history. The money is the sender's own wallet now. Capping how much of their
 * own XLM a stranger may put into a claim would be a limit on them, not a
 * protection of anything.
 *
 * What is still the operator's, and so still worth bounding, is the relayer's
 * sponsorship: every outstanding claim locks three base reserves of it, and
 * every collection costs a fee and the recipient's account reserve. That is
 * bounded by two things that remain — the per-IP speed bump below, and the
 * float floor `prepareSend` checks before it agrees to sponsor anything.
 */

/**
 * Shared secret for the scheduled sweep at /api/cron/sweep.
 *
 * Empty by default, and an empty secret refuses every request rather than
 * allowing every request: a sweep moves money, and the usual "no secret
 * configured means open" default would hand a stranger the trigger.
 */
export const CRON_SECRET = () => str("CRON_SECRET", "");

/** Per-IP cap on the send endpoint. A speed bump: it lives in a per-instance
 *  Map, resets on every cold start, and any home IPv6 connection has 2^64
 *  addresses to spend. What it protects is the relayer's sponsorship, not
 *  anybody's money. */
export const SEND_PER_IP_PER_HOUR = () => num("COURIER_SEND_PER_IP_PER_HOUR", 10);

// ── sending to an X handle ─────────────────────────────────────────────────

/**
 * Where this deployment answers, as an absolute origin.
 *
 * It exists for one reason: the OAuth redirect URI has to be a string the
 * authorisation server was told about in advance, and it has to be *this*
 * string, byte for byte. Deriving it from the incoming request's Host header
 * would let a stranger's proxy name the redirect, which is how an
 * authorisation code ends up delivered somewhere it should not be.
 */
const LOCAL_HOST = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i;

export const ORIGIN = () => {
  const value = str(
    "COURIER_ORIGIN",
    IS_MAINNET() ? "https://www.courier.cash" : "http://localhost:3300",
  );

  /* The testnet default is a local address, which is exactly right for
     `npm run dev` and silently wrong for a deployed testnet build. Two things
     break and neither says so where it happens: the OAuth redirect stops
     matching the one string X was told about, and the session cookie loses
     Secure on a site served over HTTPS. Running on a host while believing the
     browser is on localhost is never a configuration anyone chose, so it is
     refused here rather than discovered at the redirect. */
  if (process.env.VERCEL && LOCAL_HOST.test(value)) {
    throw new ConfigError(
      `COURIER_ORIGIN is unset, so this deployment believes it answers at ${value}. ` +
        "Set it to the origin it is really served from, such as https://www.courier.cash. " +
        "It only defaults to localhost because STELLAR_NETWORK is testnet.",
    );
  }

  return value;
};

/** The X OAuth 2.0 app. A confidential client: id and secret both. */
export const X_CLIENT_ID = () => str("X_CLIENT_ID", "");
export const X_CLIENT_SECRET = () => str("X_CLIENT_SECRET", "");

/** True when the deployment can actually run the X flow. The send screen asks
 *  this before it offers the handle tab, so an unconfigured build says "not
 *  switched on" rather than failing at the redirect. */
export const X_CONFIGURED = () => X_CLIENT_ID() !== "" && X_CLIENT_SECRET() !== "";

/** Where X sends the browser back. Registered in the X developer console as
 *  the app's one callback URL; it must match this exactly. */
export const X_CALLBACK_URL = () => `${ORIGIN()}/api/x/callback`;

/**
 * The root secret that every handle's claim key is derived from.
 *
 * This is the hinge of the whole X flow and deserves to be read slowly. A
 * claim addressed to @alice is addressed to a Stellar key derived from this
 * secret and the handle, so whoever holds this secret can derive the key for
 * every handle and claim anything outstanding. It is exactly as sensitive as
 * STELLAR_RELAYER_SECRET, and rotating it strands every unclaimed handle send
 * until the sweep returns it to the sender.
 *
 * 32 bytes of hex. `npm run setup:x` generates one.
 */
export const X_KEY_SECRET = () => str("COURIER_X_KEY_SECRET", "");

/**
 * Signs the short-lived cookie that says "this browser proved it is @alice".
 *
 * Separate from X_KEY_SECRET on purpose: this one only has to survive long
 * enough to sign a fifteen-minute session, and rotating it logs everyone out
 * rather than stranding money.
 */
export const SESSION_SECRET = () => str("COURIER_SESSION_SECRET", "");

/** How long a proven X identity is good for. Short: it is only ever used to
 *  authorise a claim that happens in the same minute as the sign-in. */
export const SESSION_TTL_MS = () => num("COURIER_SESSION_TTL_MS", 15 * 60_000);

/** Claims a single X identity may collect per hour. */
export const CLAIM_PER_X_USER_PER_HOUR = () =>
  num("COURIER_CLAIM_PER_X_USER_PER_HOUR", 20);

/**
 * The floor on a handle send, in XLM.
 *
 * Not a policy number: arithmetic. A handle claim does not leave the money in
 * the Courier-derived account — it opens an account the recipient alone holds
 * and merges the derived one away. A new Stellar account cannot exist below
 * the minimum balance (two base reserves, 1 XLM at today's), so a send worth
 * less than that cannot be delivered into an account of the recipient's own.
 */
export const MIN_HANDLE_SEND_XLM = () => num("COURIER_MIN_HANDLE_SEND_XLM", 1.5);
