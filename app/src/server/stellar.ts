import "server-only";

import {
  Asset,
  Claimant,
  Config,
  Horizon,
  Keypair,
  Memo,
  Operation,
  Transaction,
  TransactionBuilder,
  getClaimableBalanceIdFromResult,
  xdr,
} from "@stellar/stellar-sdk";

import { ApiError } from "./errors.ts";
import {
  FEE_CAP_PER_OP,
  FEE_PER_OP,
  HORIZON_TIMEOUT_MS,
  HORIZON_URL,
  MAX_SEND_XLM,
  MIN_RELAYER_FLOAT_XLM,
  NETWORK,
  NETWORK_PASSPHRASE,
  type StellarNetwork,
  SEQUENCE_WAIT_MS,
  SUBMIT_ATTEMPTS,
  relayerKeypair,
} from "./config.ts";
import { backoffMs, nextFee, readFailure, verdict, verdictFor } from "./retry.ts";
import { acquire, queueDepth, type Lease } from "./sequence.ts";
import { takeChannel } from "./channels.ts";

/**
 * ───────────────────────────────────────────────────────────────────────────
 * THE TRANSACTION ENGINE
 * ───────────────────────────────────────────────────────────────────────────
 *
 * Adapted — not reinvented — from `courier/stellar/src/index.js`, which is the
 * reference implementation and carries the full write-up of the mechanic in
 * its README. The operation list, their per-operation source accounts, their
 * order and the two-signature rule below are that package's, verified against
 * testnet there first.
 *
 * It is a port rather than an import for one reason: this app deploys to
 * Vercel with Root Directory `app`, so `../stellar` is not inside the
 * deployment context and `file:../stellar` would resolve to nothing in the
 * build. Keeping it here, in TypeScript, in one file, is the only honest way
 * to ship it. If you change the mechanic, change it in both places.
 *
 * Differences from the reference engine, all deliberate:
 *
 *   - native XLM only. No `changeTrust`, no asset arguments, so no trustline
 *     operation and none of the `AUTH_REQUIRED` branch the reference engine
 *     documents. That is the path that was proven first and it is what this
 *     deployment uses.
 *   - config comes from `process.env` only (see config.ts), never from a .env
 *     file read at runtime.
 *   - the recipient keypair is supplied by the caller, derived from the split
 *     key in derive.ts, instead of being generated here.
 *   - `getClaimStatus` additionally reads the expiry out of the sender's
 *     claimant predicate, because the UI needs it and nothing else records it.
 *   - Horizon failures are translated into `ApiError` codes the UI renders.
 *   - submissions go through `send()` below rather than straight at Horizon,
 *     so a sequence-number collision, a fee surge or a timed-out submission is
 *     survivable. The reference engine submits once and reports what happens,
 *     which is right for a script and wrong for a shared float that several
 *     people hit at the same moment. The policy lives in retry.ts.
 *   - every operation names its source account explicitly, because the
 *     envelope is sourced from a channel account when one is configured
 *     (channels.ts) and from the funded account when none is. The operations
 *     are identical either way; only who supplies the sequence number and pays
 *     the fee moves.
 */

const TX_TIMEOUT_SECONDS = 180;

/** Testnet and pubnet both sit at 0.5 XLM. Read from the ledger if that ever
 *  stops being true; it is only used for the "can we afford this" pre-checks. */
const BASE_RESERVE_XLM = 0.5;

/** An outstanding claimable balance raises the sender's own minimum balance by
 *  two base reserves, measured in the reference engine (`npm run probe:reserve`).
 *  Denominated in XLM whatever the claim's asset is. */
const CLAIM_LOCK_XLM = 2 * BASE_RESERVE_XLM;

/** `Config.setTimeout` is global to the SDK and defaults to 0, meaning no
 *  timeout at all. Applied here, once, so that every Horizon call this module
 *  makes is bounded — including the ones inside the SDK's own helpers. */
let appliedTimeoutMs = -1;

function server(): Horizon.Server {
  const url = HORIZON_URL();
  const timeout = HORIZON_TIMEOUT_MS();
  if (appliedTimeoutMs !== timeout) {
    Config.setTimeout(timeout);
    appliedTimeoutMs = timeout;
  }
  return new Horizon.Server(url, { allowHttp: url.startsWith("http://") });
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/**
 * Confirm that the Horizon we are talking to is on the network we are signing
 * for, once per process, before any money moves.
 *
 * Deriving the passphrase and the URL from one `STELLAR_NETWORK` word already
 * makes a mismatch unconfigurable from our side. This catches the other side:
 * a custom `STELLAR_HORIZON_URL` pointed at the wrong network, a provider
 * quietly serving testnet from a mainnet-looking hostname. Horizon's root
 * endpoint reports its own `network_passphrase`, so the question has a cheap
 * authoritative answer and there is no reason to assume instead.
 *
 * Fails closed, and loudly: signing a mainnet-valid envelope and handing it to
 * a testnet operator means a replayable transaction that spends real float is
 * now in someone else's logs.
 */
let verifiedNetworkFor: string | null = null;

async function assertNetwork(): Promise<void> {
  const url = HORIZON_URL();
  const expected = NETWORK_PASSPHRASE();
  if (verifiedNetworkFor === `${url}|${expected}`) return;

  let reported: string | undefined;
  try {
    const r = await fetch(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(HORIZON_TIMEOUT_MS()),
    });
    if (r.ok) {
      reported = ((await r.json()) as { network_passphrase?: string })
        .network_passphrase;
    }
  } catch {
    // fall through to the unreachable branch below
  }

  if (!reported) {
    throw new ApiError(
      "server_misconfigured",
      "Courier cannot reach the Stellar network right now. Nothing was moved.",
      503,
      `Horizon root unreadable at ${url}; refusing to sign unverified`,
    );
  }
  if (reported !== expected) {
    throw new ApiError(
      "server_misconfigured",
      "Courier is misconfigured and has stopped. Nothing was moved.",
      503,
      `network mismatch: ${url} reports ${JSON.stringify(reported)}, ` +
        `STELLAR_NETWORK=${NETWORK()} expects ${JSON.stringify(expected)}`,
    );
  }
  verifiedNetworkFor = `${url}|${expected}`;
}

// ── amounts ────────────────────────────────────────────────────────────────

/** Stellar amounts are 7-decimal fixed point. Anything else is a bug upstream. */
export function formatAmount(amount: number | string): string {
  const s = typeof amount === "number" ? amount.toFixed(7) : String(amount).trim();
  if (!/^\d+(\.\d{1,7})?$/.test(s)) {
    throw new ApiError("bad_request", "That amount is not a valid number.");
  }
  if (Number(s) <= 0) {
    throw new ApiError("bad_request", "Enter an amount above zero.");
  }
  // trim trailing zeros so the ledger and the UI agree on "3" vs "3.0000000"
  return s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s;
}

// ── Horizon error translation ──────────────────────────────────────────────

type HorizonErrorBody = {
  title?: string;
  status?: number;
  extras?: {
    result_codes?: { transaction?: string; operations?: string[] };
    result_xdr?: string;
  };
};

function horizonBody(err: unknown): HorizonErrorBody | null {
  const r = (err as { response?: { data?: HorizonErrorBody } })?.response?.data;
  return r ?? null;
}

const UNDERFUNDED = new Set([
  "op_underfunded",
  "op_low_reserve",
  "tx_insufficient_balance",
]);

/**
 * Horizon's own payload is far more useful than the thrown message, and the
 * operation result codes are what tell "already claimed" apart from "broke".
 */
function translate(err: unknown, context: string): ApiError {
  const body = horizonBody(err);
  if (!body) {
    return new ApiError(
      "network",
      "We could not reach the Stellar network just now. Nothing was moved.",
      502,
      `${context}: ${(err as Error)?.message ?? String(err)}`,
    );
  }

  const codes = body.extras?.result_codes;
  const ops = codes?.operations ?? [];
  const detail = `${context}: ${body.title ?? ""} ${JSON.stringify(codes ?? {})}`;

  if (ops.some((c) => UNDERFUNDED.has(c)) || codes?.transaction === "tx_insufficient_balance") {
    return new ApiError(
      "insufficient_funds",
      "The Courier float is empty, so nothing could be sent. Nothing was charged.",
      503,
      detail,
    );
  }

  if (ops.includes("op_no_trust") || ops.includes("op_not_authorized")) {
    return new ApiError(
      "network",
      "This asset cannot be delivered to a brand-new account.",
      400,
      detail,
    );
  }

  if (ops.includes("op_does_not_exist")) {
    return new ApiError(
      "not_found",
      "That claim is no longer on the ledger.",
      404,
      detail,
    );
  }

  if (ops.includes("op_cannot_claim")) {
    // Either the predicate is not satisfiable yet, or this key is not a
    // claimant. The callers above check both before submitting, so reaching
    // here means the ledger closed on the other side of a deadline.
    return new ApiError(
      "not_expired_yet",
      "The ledger refused that claim. It may not be due yet.",
      409,
      detail,
    );
  }

  // These two are the retryable ones. Reaching translate() with them means
  // `send()` already retried as many times as it is allowed to, so the
  // message says "busy" rather than "broken".
  if (codes?.transaction === "tx_bad_seq") {
    return new ApiError(
      "network",
      "Courier is sending several things at once just now. Nothing was moved. Try again in a moment.",
      503,
      detail,
    );
  }

  if (codes?.transaction === "tx_insufficient_fee") {
    return new ApiError(
      "network",
      "The Stellar network is congested and the fee Courier offered was refused. Nothing was moved.",
      503,
      detail,
    );
  }

  return new ApiError(
    "network",
    "The Stellar network rejected that. Nothing was moved.",
    502,
    detail,
  );
}

// ── submission ─────────────────────────────────────────────────────────────

/**
 * The fields every caller here needs from a transaction, whether it came back
 * from a submission or was found on the ledger afterwards. Horizon returns two
 * different record shapes for those two cases; they agree on these three.
 */
type Submitted = {
  hash: string;
  result_xdr: string;
  feeChargedStroops: string;
};

function submittedFrom(res: {
  hash: string;
  result_xdr: string;
  fee_charged?: string | number;
}): Submitted {
  return {
    hash: res.hash,
    result_xdr: res.result_xdr,
    feeChargedStroops: res.fee_charged === undefined ? "" : String(res.fee_charged),
  };
}

/** The envelope's own hash, hex, which is the id Horizon files it under. The
 *  SDK returns raw bytes. */
function hashOf(tx: Transaction): string {
  return Buffer.from(tx.hash()).toString("hex");
}

/** How many times to ask the ledger about a transaction whose fate is unknown,
 *  before trying the much blunter instrument of resubmitting it. */
const RECONCILE_LOOKUPS = 3;

/**
 * Did this exact envelope reach a ledger? Looked up by hash, which is the only
 * question that can be asked safely after a timeout.
 *
 * Returns `null` for "not there", which covers both "never arrived" and "has
 * not been indexed yet" — the caller distinguishes them by asking again.
 */
async function findOnLedger(hash: string): Promise<
  { ok: true; tx: Submitted } | { ok: false; failed: true } | null
> {
  try {
    const r = await server().transactions().transaction(hash).call();
    if (r.successful === false) return { ok: false, failed: true };
    return { ok: true, tx: submittedFrom(r) };
  } catch {
    // 404 while Horizon catches up, or Horizon still unreachable. Either way
    // there is nothing to report yet.
    return null;
  }
}

/**
 * Resolve a submission whose outcome is unknown, without ever building a
 * second envelope.
 *
 * The order matters. Asking the ledger is free of consequences, so that comes
 * first and is repeated. Resubmitting is safe only because it is the *same*
 * envelope: identical hash, identical sequence number, so if the first copy
 * did land the second is rejected rather than applied twice.
 *
 * If it still cannot be resolved, the caller is told exactly that. It is a
 * worse answer than "sent" or "failed", and it is the only honest one.
 */
async function reconcile(tx: Transaction, hash: string, context: string): Promise<Submitted> {
  for (let look = 0; look < RECONCILE_LOOKUPS; look += 1) {
    const found = await findOnLedger(hash);
    if (found?.ok) return found.tx;
    if (found && !found.ok) {
      throw new ApiError(
        "network",
        "The Stellar network rejected that. Nothing was moved.",
        502,
        `${context}: ${hash} applied and failed`,
      );
    }
    await sleep(backoffMs(look));
  }

  try {
    return submittedFrom(await server().submitTransaction(tx));
  } catch (err) {
    const again = readFailure(err);
    if (again.transactionCode === "tx_bad_seq") {
      // Something consumed this sequence number. If it was this transaction,
      // the hash is now on the ledger; if it was not, nothing of ours moved.
      const found = await findOnLedger(hash);
      if (found?.ok) return found.tx;
      throw translate(err, `${context}: sequence consumed elsewhere`);
    }
    if (again.transactionCode) throw translate(err, context);
  }

  throw new ApiError(
    "submit_unconfirmed",
    "Courier lost contact with Stellar while sending this. It may still have gone through. Check the transaction before sending again.",
    504,
    `${context}: ${hash} unresolved after ${RECONCILE_LOOKUPS} lookups and a resubmit`,
  );
}

/**
 * Build, sign and submit, surviving the failures that are nobody's fault.
 *
 * `prepare` is called once per rebuild rather than once per submission, which
 * is deliberate: `TransactionBuilder.build()` increments the sequence number
 * held on the account object it was handed, so calling it twice produces two
 * different envelopes. A retry that must stay byte-identical therefore reuses
 * the transaction it already has, and a retry that must not reloads the
 * account from the ledger first.
 *
 * `account` lets a caller hand over an AccountResponse it has already loaded —
 * both create and claim read the source account anyway, to check the float —
 * so the happy path costs one Horizon read rather than two.
 */
async function send({
  context,
  sourceKey,
  account,
  prepare,
}: {
  context: string;
  sourceKey: string;
  account?: Horizon.AccountResponse;
  prepare: (account: Horizon.AccountResponse, feePerOp: string) => Transaction;
}): Promise<Submitted> {
  // A channel account, when one is configured, is the source of the envelope:
  // it supplies the sequence number and pays the fee, while every operation
  // keeps the explicit source it was given. That is what lets several of these
  // sit in one ledger instead of queueing a ledger apart — see channels.ts.
  const channel = await takeChannel(SEQUENCE_WAIT_MS());

  if (channel.kind === "busy") {
    throw new ApiError(
      "rate_limited",
      "Courier is sending for several people at once just now. Nothing was moved. Try again in a few seconds.",
      503,
      `${context}: no turn on any of ${channel.channels} channels within ${SEQUENCE_WAIT_MS()}ms, deepest ${channel.deepest}`,
    );
  }

  if (channel.kind === "turn") {
    const { keypair, lease } = channel.turn;
    try {
      return await sendInTurn({
        context: `${context} ch${channel.index}`,
        // The channel's own sequence number, always read fresh: the account
        // the caller pre-loaded is the funded one, which is no longer the
        // envelope source.
        sourceKey: keypair.publicKey(),
        prepare: (source, feePerOp) => {
          const tx = prepare(source, feePerOp);
          // The operation signatures are the caller's. This is the envelope's.
          tx.sign(keypair);
          return tx;
        },
        lease,
      });
    } finally {
      lease.release();
    }
  }

  // No channels configured. The funded account is the envelope source, so
  // everything from here to the end of the submission is its turn: without
  // this, two requests arriving together read the same sequence number and the
  // ledger refuses one of them.
  const lease = await acquire(sourceKey, SEQUENCE_WAIT_MS());
  if (!lease) {
    throw new ApiError(
      "rate_limited",
      "Courier is sending for several people at once just now. Nothing was moved. Try again in a few seconds.",
      503,
      `${context}: no turn on ${sourceKey.slice(0, 6)}… within ${SEQUENCE_WAIT_MS()}ms, depth ${queueDepth(sourceKey)}`,
    );
  }
  try {
    return await sendInTurn({ context, sourceKey, account, prepare, lease });
  } finally {
    lease.release();
  }
}

async function sendInTurn({
  context,
  sourceKey,
  account,
  prepare,
  lease,
}: {
  context: string;
  sourceKey: string;
  account?: Horizon.AccountResponse;
  prepare: (account: Horizon.AccountResponse, feePerOp: string) => Transaction;
  lease: Lease;
}): Promise<Submitted> {
  const attempts = SUBMIT_ATTEMPTS();
  // An account loaded before the queue was joined has a sequence number that
  // the caller in front of us has since used. Only an uncontended turn may
  // reuse it.
  let source =
    account && !lease.contended ? account : await server().loadAccount(sourceKey);
  if (lease.contended) {
    console.log("[courier]", `${context}: waited ${lease.waitedMs}ms for its turn`);
  }
  let feePerOp = FEE_PER_OP();
  let tx = prepare(source, feePerOp);
  let last: unknown = null;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return submittedFrom(await server().submitTransaction(tx));
    } catch (err) {
      last = err;
      const plan = verdict(err);
      const codes = horizonBody(err)?.extras?.result_codes;
      console.error(
        "[courier]",
        `${context}: attempt ${attempt + 1}/${attempts} ${plan}`,
        JSON.stringify(codes ?? {}),
      );

      if (plan === "reconcile") return reconcile(tx, hashOf(tx), context);
      if (plan === "fatal") throw translate(err, context);
      if (attempt === attempts - 1) break;

      await sleep(backoffMs(attempt));

      if (plan !== "retry_same") {
        // A fresh read of the account, because the sequence number we were
        // using is either stale or already spent.
        source = await server().loadAccount(sourceKey);
        if (plan === "retry_higher_fee") {
          feePerOp = nextFee(feePerOp, FEE_CAP_PER_OP());
        }
        tx = prepare(source, feePerOp);
      }
    }
  }

  throw translate(last, `${context} after ${attempts} attempts`);
}

// ── float accounting ───────────────────────────────────────────────────────

export type Float = {
  publicKey: string;
  balanceXlm: number;
  /** Balance minus the account's own minimum balance: what can actually move. */
  spendableXlm: number;
  /** How many more claims this account's reserves can back, as a sanity figure. */
  exists: boolean;
};

/**
 * Minimum balance = (2 + subentries + num_sponsoring - num_sponsored) * reserve.
 * Every outstanding claim and every sponsored recipient account pushes this up,
 * which is why "balance" on its own tells you nothing about what you can send.
 */
export function floatOf(a: Horizon.AccountResponse): Float {
  const native = a.balances.find((b) => b.asset_type === "native");
  const balance = Number(native?.balance ?? "0");
  const entries =
    2 +
    Number(a.subentry_count ?? 0) +
    Number(a.num_sponsoring ?? 0) -
    Number(a.num_sponsored ?? 0);
  const minimum = Math.max(1, entries) * BASE_RESERVE_XLM;
  // Selling liabilities are committed to open offers and cannot be spent even
  // though they are still in the balance. Neither Courier account places
  // offers, so this is normally zero — it is subtracted anyway because the one
  // deployment where it is not zero is the one where a silent overstatement
  // would cost real money.
  const committed = Number(
    (native as { selling_liabilities?: string } | undefined)?.selling_liabilities ?? "0",
  );
  return {
    publicKey: a.accountId(),
    balanceXlm: balance,
    spendableXlm: Math.max(0, balance - minimum - committed),
    exists: true,
  };
}

export async function readFloat(publicKey: string): Promise<Float> {
  try {
    return floatOf(await server().loadAccount(publicKey));
  } catch (err) {
    const status = (err as { response?: { status?: number } })?.response?.status;
    if (status === 404) {
      return { publicKey, balanceXlm: 0, spendableXlm: 0, exists: false };
    }
    throw translate(err, `readFloat(${publicKey.slice(0, 6)}…)`);
  }
}

// ── 1. create ──────────────────────────────────────────────────────────────

export type CreatedClaim = {
  balanceId: string;
  recipientPublicKey: string;
  txHash: string;
  expiresAt: string;
  feeChargedStroops: string;
  amount: string;
};

// ── 2. claim — the hard part ───────────────────────────────────────────────

export type ClaimedFunds = {
  recipientPublicKey: string;
  amount: string;
  txHash: string;
  operations: string[];
  feeChargedStroops: string;
  /** Whether the recipient account had to be created by this transaction. */
  accountCreated: boolean;
};

/**
 * Redeem a claim for a recipient who owns nothing at all: no account, no XLM,
 * no way to pay a fee. One transaction, sourced and paid for by the relayer,
 * with explicit per-operation source accounts:
 *
 *   1  beginSponsoringFutureReserves(sponsoredId = recipient)   relayer
 *   2  createAccount(recipient, startingBalance = "0")          relayer
 *   3  endSponsoringFutureReserves()                            recipient
 *   4  claimClaimableBalance(balanceId)                         recipient
 *
 * `startingBalance: "0"` is legal only inside the sponsorship sandwich.
 * Signed by both keys; atomic, so a failed claim rolls the account creation
 * back with it. Operations 1-3 are skipped for a recipient that already has an
 * account, which is what a retry hits.
 */
export async function claimFunds({
  recipient,
  balanceId,
}: {
  recipient: Keypair;
  balanceId: string;
}): Promise<ClaimedFunds> {
  await assertNetwork();
  const relayer = relayerKeypair();
  const srv = server();

  // Three independent reads, so they go together rather than one after
  // another: the balance, the relayer's account (its float *and* the sequence
  // number this transaction is built on, which used to be two loads of the
  // same account), and whether the recipient already exists.
  //
  // `allSettled` rather than `all` on purpose. A rejection order is a race,
  // and the caller of this function deserves the most specific reason rather
  // than whichever read happened to fail first — so every failure is kept and
  // then examined in the order the UI cares about.
  const [balanceRead, relayerRead, recipientRead] = await Promise.allSettled([
    loadBalance(balanceId),
    srv.loadAccount(relayer.publicKey()),
    srv.loadAccount(recipient.publicKey()),
  ]);

  if (balanceRead.status === "rejected") throw balanceRead.reason;
  const balance = balanceRead.value;

  // Is the derived key actually a claimant? This is where a wrong passphrase
  // is caught: it derives a different, perfectly valid keypair that simply is
  // not on this balance. Checking here costs one read and saves a doomed
  // transaction and its fee.
  const claimant = (balance.claimants ?? []).find(
    (c) => c.destination === recipient.publicKey(),
  );
  if (!claimant) {
    throw new ApiError(
      "bad_passphrase",
      "That passphrase does not unlock this link.",
      403,
    );
  }

  if (relayerRead.status === "rejected") {
    const status = (relayerRead.reason as { response?: { status?: number } })?.response
      ?.status;
    if (status === 404) {
      throw new ApiError(
        "server_misconfigured",
        "The Courier relayer account does not exist on this network.",
        503,
        `relayer ${relayer.publicKey()} missing on ${HORIZON_URL()}`,
      );
    }
    throw translate(relayerRead.reason, "claimFunds: loadAccount(relayer)");
  }
  const account = relayerRead.value;
  const relayerFloat = floatOf(account);
  // The relayer must be able to lock one account reserve (2 x base) plus fees.
  if (relayerFloat.spendableXlm < CLAIM_LOCK_XLM + 0.01) {
    throw new ApiError(
      "insufficient_funds",
      "Courier cannot open an account for you right now. The money is still waiting on your link.",
      503,
      `relayer spendable ${relayerFloat.spendableXlm} < ${CLAIM_LOCK_XLM}`,
    );
  }

  // A rejected read here is the ordinary case: no account yet. Anything other
  // than a 404 is treated the same way, because the sponsorship sandwich is
  // the safe guess — if the account does exist after all, the ledger refuses
  // the createAccount and nothing is half-done.
  const existing = recipientRead.status === "fulfilled";

  const operations: string[] = [];
  if (!existing) {
    operations.push(
      "beginSponsoringFutureReserves (src: relayer)",
      "createAccount startingBalance=0 (src: relayer)",
      "endSponsoringFutureReserves (src: recipient)",
    );
  }
  operations.push("claimClaimableBalance (src: recipient)");

  const res = await send({
    context: "claimFunds",
    sourceKey: relayer.publicKey(),
    account,
    prepare: (source, feePerOp) => {
      const builder = new TransactionBuilder(source, {
        fee: feePerOp,
        networkPassphrase: NETWORK_PASSPHRASE(),
      });

      if (!existing) {
        builder.addOperation(
          Operation.beginSponsoringFutureReserves({
            sponsoredId: recipient.publicKey(),
            source: relayer.publicKey(),
          }),
        );
        builder.addOperation(
          Operation.createAccount({
            destination: recipient.publicKey(),
            startingBalance: "0",
            source: relayer.publicKey(),
          }),
        );
        builder.addOperation(
          Operation.endSponsoringFutureReserves({ source: recipient.publicKey() }),
        );
      }

      builder.addOperation(
        Operation.claimClaimableBalance({
          balanceId,
          source: recipient.publicKey(),
        }),
      );

      const tx = builder.setTimeout(TX_TIMEOUT_SECONDS).build();
      // Relayer for the envelope and its own operations, recipient for theirs.
      tx.sign(relayer, recipient);
      return tx;
    },
  });

  return {
    recipientPublicKey: recipient.publicKey(),
    amount: balance.amount,
    txHash: res.hash,
    operations,
    feeChargedStroops: res.feeChargedStroops,
    accountCreated: !existing,
  };
}

// ── 2b. claim to an account the recipient alone holds ──────────────────────

export type ClaimedToOwn = {
  /** The account the money ended up in. Created by this transaction. */
  ownPublicKey: string;
  /** Its key, generated for this claim, handed back once, never stored. */
  ownSecret: string;
  amount: string;
  /** The transaction that delivered the money. */
  txHash: string;
  /**
   * The follow-up transaction that closed the per-handle account, or null if
   * it could not be closed this time. Either way the recipient has been paid:
   * see closeHandleAccount.
   */
  closeTxHash: string | null;
  operations: string[];
  feeChargedStroops: string;
};

/**
 * Redeem a claim addressed to a derived key, and do not leave the money there.
 *
 * This is the handle path, and it exists because of one property of derived
 * keys: a send to @alice is addressed to a key computed from her handle, so
 * every send to @alice is addressed to the *same* key. Money left sitting in
 * that account would belong to whoever holds the handle — today's owner, and
 * equally whoever owns it next year. So the account is used as a courier and
 * emptied in the same transaction that opens it:
 *
 *   1. BeginSponsoringFutureReserves(derived)       source: relayer
 *   2. CreateAccount(derived, 0)                    source: relayer
 *   3. EndSponsoringFutureReserves()                source: derived
 *   4. ClaimClaimableBalance(balanceId)             source: derived
 *   5. BeginSponsoringFutureReserves(own)           source: relayer
 *   6. CreateAccount(own, <the whole amount>)       source: derived
 *   7. EndSponsoringFutureReserves()                source: own
 *
 * Operations 1-3 are skipped when the derived account already exists, which is
 * what a retry or a second claim to the same handle hits.
 *
 * The account itself is then closed by `closeHandleAccount` in a second
 * transaction — the ledger will not merge an account created in the same
 * ledger — into the recipient's new account. That sends anything an earlier
 * interrupted claim left behind to the person collecting (it is theirs: the
 * same handle), and returns the reserve to the relayer, which is the sponsor.
 * So the permanent cost of a delivered handle claim is the same one account
 * reserve as a delivered link claim, plus a second fee.
 *
 * The recipient's account is sponsored exactly as in the link path, so the
 * full amount stays spendable rather than a reserve being taken out of it.
 *
 * Three signatures: the relayer for the envelope and its own operations, the
 * derived key for the claim and the hand-over, and the new account for its own
 * end-of-sponsorship. None of them is the recipient's to keep except the last,
 * which is returned to them and kept nowhere.
 */
export async function claimToOwnAccount({
  derived,
  balanceId,
}: {
  derived: Keypair;
  balanceId: string;
}): Promise<ClaimedToOwn> {
  await assertNetwork();
  const relayer = relayerKeypair();
  const srv = server();

  const own = Keypair.random();

  const [balanceRead, relayerRead, derivedRead] = await Promise.allSettled([
    loadBalance(balanceId),
    srv.loadAccount(relayer.publicKey()),
    srv.loadAccount(derived.publicKey()),
  ]);

  if (balanceRead.status === "rejected") throw balanceRead.reason;
  const balance = balanceRead.value;

  // The authorisation, and the only one there is: is the key derived from the
  // handle this caller proved they own actually a claimant on this balance?
  // A memo saying `x|alice` does not appear anywhere in this decision.
  const claimant = (balance.claimants ?? []).find(
    (c) => c.destination === derived.publicKey(),
  );
  if (!claimant) {
    throw new ApiError(
      "wrong_handle",
      "This money is addressed to a different X account.",
      403,
    );
  }

  if (relayerRead.status === "rejected") {
    const status = (relayerRead.reason as { response?: { status?: number } })?.response
      ?.status;
    if (status === 404) {
      throw new ApiError(
        "server_misconfigured",
        "The Courier relayer account does not exist on this network.",
        503,
        `relayer ${relayer.publicKey()} missing on ${HORIZON_URL()}`,
      );
    }
    throw translate(relayerRead.reason, "claimToOwnAccount: loadAccount(relayer)");
  }
  const account = relayerRead.value;

  // Two account reserves are locked at once here — the derived account and the
  // recipient's — and only one of them comes back. The floor is checked
  // against both, because a transaction that runs out halfway is one that
  // leaves the money in the courier account.
  const relayerFloat = floatOf(account);
  if (relayerFloat.spendableXlm < 2 * CLAIM_LOCK_XLM + 0.01) {
    throw new ApiError(
      "insufficient_funds",
      "Courier cannot open an account for you right now. The money is still waiting.",
      503,
      `relayer spendable ${relayerFloat.spendableXlm} < ${2 * CLAIM_LOCK_XLM}`,
    );
  }

  const derivedExists = derivedRead.status === "fulfilled";
  const amount = formatAmount(balance.amount);

  const operations: string[] = [];
  if (!derivedExists) {
    operations.push(
      "beginSponsoringFutureReserves (src: relayer, for: derived)",
      "createAccount derived startingBalance=0 (src: relayer)",
      "endSponsoringFutureReserves (src: derived)",
    );
  }
  operations.push(
    "claimClaimableBalance (src: derived)",
    "beginSponsoringFutureReserves (src: relayer, for: recipient)",
    `createAccount recipient startingBalance=${amount} (src: derived)`,
    "endSponsoringFutureReserves (src: recipient)",
  );

  const res = await send({
    context: "claimToOwnAccount",
    sourceKey: relayer.publicKey(),
    account,
    prepare: (source, feePerOp) => {
      const builder = new TransactionBuilder(source, {
        fee: feePerOp,
        networkPassphrase: NETWORK_PASSPHRASE(),
      });

      if (!derivedExists) {
        builder.addOperation(
          Operation.beginSponsoringFutureReserves({
            sponsoredId: derived.publicKey(),
            source: relayer.publicKey(),
          }),
        );
        builder.addOperation(
          Operation.createAccount({
            destination: derived.publicKey(),
            startingBalance: "0",
            source: relayer.publicKey(),
          }),
        );
        builder.addOperation(
          Operation.endSponsoringFutureReserves({ source: derived.publicKey() }),
        );
      }

      builder.addOperation(
        Operation.claimClaimableBalance({
          balanceId,
          source: derived.publicKey(),
        }),
      );

      // The hand-over. The recipient's account is sponsored by the relayer and
      // funded by the derived one, so the whole claimed amount arrives
      // spendable and nothing is held back as their reserve.
      builder.addOperation(
        Operation.beginSponsoringFutureReserves({
          sponsoredId: own.publicKey(),
          source: relayer.publicKey(),
        }),
      );
      builder.addOperation(
        Operation.createAccount({
          destination: own.publicKey(),
          startingBalance: amount,
          source: derived.publicKey(),
        }),
      );
      builder.addOperation(
        Operation.endSponsoringFutureReserves({ source: own.publicKey() }),
      );

      const tx = builder.setTimeout(TX_TIMEOUT_SECONDS).build();
      tx.sign(relayer, derived, own);
      return tx;
    },
  });

  // The money has arrived. What is left is tidying, and it is deliberately
  // after the fact: see closeHandleAccount for why it cannot ride along.
  const closed = await closeHandleAccount(derived, own.publicKey());
  if (closed) operations.push("accountMerge recipient (src: derived, second tx)");

  return {
    ownPublicKey: own.publicKey(),
    ownSecret: own.secret(),
    amount: balance.amount,
    txHash: res.hash,
    closeTxHash: closed,
    operations,
    feeChargedStroops: res.feeChargedStroops,
  };
}

/**
 * Close the per-handle account into the account that just collected.
 *
 * This is a second transaction on purpose, and the reason is a ledger rule
 * rather than a preference: `accountMerge` is refused with
 * `op_seq_num_too_far` when the account being merged was created in the same
 * ledger, because a new account's sequence number starts at the current
 * ledger's own starting number. The eight-operation version of this — create,
 * claim, hand over, merge, all in one — was built and submitted, and testnet
 * rejected exactly that last operation with the other seven succeeding. One
 * ledger later the same merge is accepted.
 *
 * So the delivery is one transaction and the tidying is another, which also
 * makes the failure modes the right way round: the recipient's money is on the
 * ledger before anything is tidied, and a merge that does not go through costs
 * the relayer one locked reserve rather than costing the recipient their
 * money. Nothing is thrown from here for the same reason — by the time it
 * runs, the claim has already succeeded.
 *
 * The destination is the recipient's own new account rather than the relayer,
 * so a balance left by an earlier interrupted claim to this handle goes to the
 * person collecting rather than to the operator. The reserve does not follow
 * the balance: it goes back to whoever sponsored it, which is the relayer.
 */
async function closeHandleAccount(
  derived: Keypair,
  destination: string,
): Promise<string | null> {
  const relayer = relayerKeypair();
  try {
    const res = await send({
      context: "closeHandleAccount",
      sourceKey: relayer.publicKey(),
      prepare: (source, feePerOp) => {
        const tx = new TransactionBuilder(source, {
          fee: feePerOp,
          networkPassphrase: NETWORK_PASSPHRASE(),
        })
          .addOperation(
            Operation.accountMerge({
              destination,
              source: derived.publicKey(),
            }),
          )
          .setTimeout(TX_TIMEOUT_SECONDS)
          .build();

        // Only the merged account's signature is needed here, and an extra one
        // is not merely redundant: the ledger refuses the whole transaction
        // with `tx_bad_auth_extra` for a signature no operation asked for.
        // Every other transaction in this file signs with the relayer because
        // the relayer sources an operation in it; this one does not, so the
        // relayer signs only when it is the envelope's own source — that is,
        // when no channel account is standing in for it.
        tx.sign(derived);
        if (source.accountId() === relayer.publicKey()) tx.sign(relayer);
        return tx;
      },
    });
    return res.hash;
  } catch (e) {
    // Left open. It holds nothing: the claimed amount went straight into the
    // recipient's account in the transaction before this one. The daily sweep
    // is where a leftover gets another go.
    console.log(
      "[courier]",
      `closeHandleAccount: left open, ${(e as Error)?.message ?? e}`,
    );
    return null;
  }
}

// ── 3. returning an unclaimed balance ─────────────────────────────────────

/**
 * Send an unclaimed balance back to whoever opened it.
 *
 * This used to be "the sender reclaims", signed with a key this server held.
 * The sender's key is in their own wallet now, so the shape changed: the
 * relayer is the *third* claimant on every claim, satisfiable a day after the
 * sender's own deadline, and this function is that claimant being used. It
 * claims the balance and pays the whole amount to the account that created
 * it, in one transaction.
 *
 * Two consequences worth stating plainly:
 *
 *   * it needs no authentication, because there is nowhere else the money can
 *     go. The destination is read off the ledger — the source of the
 *     operation that created the balance — not off the request.
 *   * between their deadline and the relayer's, the money is the sender's to
 *     take back in their own wallet, which holds the claimant that can. A
 *     claim whose window has closed but whose grace period has not is refused
 *     here, and that refusal is the honest answer rather than a failure.
 *
 * It is atomic: if the payment cannot be made, the claim does not happen
 * either, and the balance stays where it is for the next attempt.
 */
export async function returnToSender({ balanceId }: { balanceId: string }): Promise<{
  txHash: string;
  feeChargedStroops: string;
  amount: string;
  destination: string;
}> {
  await assertNetwork();
  const relayer = relayerKeypair();

  const balance = await loadBalance(balanceId);
  const dueAt = expiryOf(balance, relayer.publicKey());
  if (!dueAt) {
    throw new ApiError(
      "bad_request",
      "Courier cannot return this one. It was not opened through Courier.",
      400,
      `returnToSender: no relayer claimant on ${balanceId}`,
    );
  }
  if (Date.parse(dueAt) > Date.now()) {
    throw new ApiError(
      "not_expired_yet",
      "This has not come back to Courier yet. Until it does it is the sender's to take back from their own wallet.",
      409,
    );
  }

  // Where it goes: the account that created the balance, read off the ledger.
  const { created } = await readHistory(balanceId);
  const destination = created?.source_account;
  if (!destination) {
    throw new ApiError(
      "network",
      "Courier could not read who opened this claim, so it will not move it.",
      502,
      `returnToSender: no create operation for ${balanceId}`,
    );
  }

  const amount = formatAmount((balance as { amount?: string }).amount ?? "0");

  const res = await send({
    context: "returnToSender",
    sourceKey: relayer.publicKey(),
    prepare: (source, feePerOp) => {
      const tx = new TransactionBuilder(source, {
        fee: feePerOp,
        networkPassphrase: NETWORK_PASSPHRASE(),
      })
        .addOperation(
          Operation.claimClaimableBalance({
            balanceId,
            source: relayer.publicKey(),
          }),
        )
        .addOperation(
          Operation.payment({
            destination,
            asset: Asset.native(),
            amount,
            source: relayer.publicKey(),
          }),
        )
        .setTimeout(TX_TIMEOUT_SECONDS)
        .build();
      tx.sign(relayer);
      return tx;
    },
  });

  return {
    txHash: res.hash,
    feeChargedStroops: res.feeChargedStroops,
    amount,
    destination,
  };
}

// ── 4. status ──────────────────────────────────────────────────────────────

export type ClaimState = "pending" | "claimed" | "reclaimed" | "missing";

export type ClaimStatus = {
  /**
   * Which network this claim lives on, carried with the claim rather than
   * compiled into the UI.
   *
   * The product used to say "Stellar testnet" and "play money" in hardcoded
   * strings, and link every receipt to the testnet explorer. On mainnet that
   * tells a recipient their real money is a toy — the one lie a payment
   * product must never tell, because somebody acts on it and throws the link
   * away. The network is server configuration, so it travels with the server's
   * answer.
   */
  network: StellarNetwork;
  state: ClaimState;
  /** Decimal string, as the ledger stores it. "0" when the entry is gone. */
  amount: string;
  /** ISO 8601, read from the sender claimant's predicate. */
  expiresAt: string | null;
  claimTxHash?: string;
  claimedBy?: string;
};

/**
 * pending   the balance entry is still on the ledger
 * claimed   gone, and the claiming operation's source was not the sender
 * reclaimed gone, and it was the sender
 * missing   gone, and no claim operation can be found for it
 *
 * The last three lean on Horizon's history retention, exactly as the reference
 * engine warns. On a pruned ingestion node a resolved claim degrades to
 * `missing`, which the UI renders as "this link does not lead anywhere" —
 * wrong but harmless, since the money has already moved either way.
 */
export async function getClaimStatus({
  balanceId,
}: {
  balanceId: string;
}): Promise<ClaimStatus> {
  if (!/^[0-9a-f]{72}$/i.test(balanceId)) {
    // Horizon answers 400 for a malformed id, and a 400 would surface as
    // "we cannot read this link right now". A link that was retyped by hand or
    // cut short when it was forwarded is not a network problem: it is missing.
    return { network: NETWORK(), state: "missing", amount: "0", expiresAt: null };
  }

  try {
    const b = await server().claimableBalances().claimableBalance(balanceId).call();
    return {
      network: NETWORK(),
      state: "pending",
      amount: b.amount,
      expiresAt: expiryOf(b as unknown as BalanceLike, null),
    };
  } catch (err) {
    // Only a genuine 404 means the entry is gone. A network blip must not be
    // reported as "missing": a payments UI would then show "already collected"
    // for money that is still sitting there.
    const status = (err as { response?: { status?: number } })?.response?.status;
    const gone = status === 404 || (err as Error)?.name === "NotFoundError";
    if (!gone) throw translate(err, "getClaimStatus");
  }

  const history = await readHistory(balanceId);
  if (!history.claim) {
    return { network: NETWORK(), state: "missing", amount: "0", expiresAt: null };
  }

  // Same reading as in loadBalance's 404 branch: back to the account that
  // opened it, or to the relayer that only claims in order to pay that
  // account, means it went home.
  let ours: string | null = null;
  try {
    ours = relayerKeypair().publicKey();
  } catch {
    /* unlabelled */
  }
  const home =
    history.claim.source_account === history.created?.source_account ||
    history.claim.source_account === ours;

  return {
    network: NETWORK(),
    state: home ? "reclaimed" : "claimed",
    // A `claim_claimable_balance` operation carries no amount — the entry it
    // emptied is gone. The amount comes from the `create_claimable_balance`
    // operation in the same history, which is how the "already collected"
    // screen can still say how much it was.
    amount: history.created?.amount ?? "0",
    expiresAt: null,
    claimTxHash: history.claim.transaction_hash,
    claimedBy: history.claim.source_account,
  };
}

// ── helpers ────────────────────────────────────────────────────────────────

type Predicate = {
  unconditional?: boolean;
  abs_before?: string;
  not?: Predicate;
  and?: Predicate[];
  or?: Predicate[];
};

type BalanceLike = {
  amount: string;
  claimants?: { destination: string; predicate: Predicate }[];
};

async function loadBalance(balanceId: string): Promise<BalanceLike> {
  if (!/^[0-9a-f]{72}$/i.test(balanceId)) {
    // Horizon answers 400, not 404, for a malformed id; the UI wants the same
    // "this link goes nowhere" screen either way.
    throw new ApiError("not_found", "That link does not lead anywhere.", 404);
  }
  try {
    const b = await server().claimableBalances().claimableBalance(balanceId).call();
    return b as unknown as BalanceLike;
  } catch (err) {
    const status = (err as { response?: { status?: number } })?.response?.status;
    if (status === 404) {
      // Gone means claimed or reclaimed. Which one matters to the UI.
      const { claim: op, created } = await readHistory(balanceId);
      if (op) {
        // Who emptied it. The money went home if the claim was made by the
        // account that opened the balance — the sender taking it back in their
        // own wallet — or by the relayer, which only ever claims in order to
        // pay that same account. Anybody else is the recipient, which is the
        // happy case.
        const backToSender: string | null = created?.source_account ?? null;
        let ours: string | null = null;
        try {
          ours = relayerKeypair().publicKey();
        } catch {
          /* unlabelled */
        }
        throw op.source_account === backToSender || op.source_account === ours
          ? new ApiError(
              "already_reclaimed",
              "This one already went back to the sender.",
              409,
            )
          : new ApiError(
              "already_claimed",
              "This money has already been collected.",
              409,
            );
      }
      throw new ApiError("not_found", "That link does not lead anywhere.", 404);
    }
    throw translate(err, "loadBalance");
  }
}

/**
 * The expiry is not stored anywhere off-ledger: it is the `abs_before` inside
 * the sender's `NOT(BEFORE_ABSOLUTE_TIME(t))` predicate. Reading it back is
 * what lets a claim link be opened on a device that has never seen it before
 * and still show the right countdown.
 */
function expiryOf(balance: BalanceLike, senderPublicKey: string | null): string | null {
  for (const c of balance.claimants ?? []) {
    if (senderPublicKey && c.destination !== senderPublicKey) continue;
    const abs = c.predicate?.not?.abs_before;
    if (abs) return new Date(abs).toISOString();
  }
  // Fall back to any NOT(abs_before) predicate on the balance, for a status
  // read on a deployment whose sender key has rotated.
  for (const c of balance.claimants ?? []) {
    const abs = c.predicate?.not?.abs_before;
    if (abs) return new Date(abs).toISOString();
  }
  return null;
}

type BalanceOperation = {
  type: string;
  source_account: string;
  transaction_hash: string;
  amount?: string;
  asset?: string;
  /** Present because the operations query asks Horizon to join the
   *  transactions in; it is where a handle send's `x|alice` label lives. */
  transaction?: { memo?: string; memo_type?: string };
};

/**
 * Horizon exposes /claimable_balances/{id}/operations, which holds the whole
 * life of a balance: the operation that created it and the one that emptied
 * it. If that route is unavailable we degrade to "missing" rather than
 * guessing — see the retention warning on getClaimStatus.
 */
async function readHistory(balanceId: string): Promise<{
  claim: BalanceOperation | null;
  created: BalanceOperation | null;
}> {
  // `join=transactions` embeds each operation's transaction, which is the one
  // cheap way to read the memo a handle send was labelled with. One request
  // either way.
  const url =
    `${HORIZON_URL()}/claimable_balances/${balanceId}/operations` +
    `?order=desc&limit=20&join=transactions`;
  try {
    // The one Horizon call this module makes with `fetch` rather than through
    // the SDK, so it needs its own bound: `Config.setTimeout` does not reach
    // it, and an unbounded read here would hang a status poll indefinitely.
    const r = await fetch(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(HORIZON_TIMEOUT_MS()),
    });
    if (!r.ok) return { claim: null, created: null };
    const body = (await r.json()) as {
      _embedded?: { records?: BalanceOperation[] };
    };
    const records = body?._embedded?.records ?? [];
    return {
      claim: records.find((o) => o.type === "claim_claimable_balance") ?? null,
      created: records.find((o) => o.type === "create_claimable_balance") ?? null,
    };
  } catch {
    return { claim: null, created: null };
  }
}

/**
 * The text memo the creating transaction carried, if it carried one.
 *
 * Used to print "this is for @alice" on a claim screen. Advisory only: see the
 * note on `claimToOwnAccount` for why a memo cannot authorise anything. Any
 * failure to read it degrades to null and the screen falls back to the generic
 * one, which is the right direction to fail in.
 */
export async function memoOf(balanceId: string): Promise<string | null> {
  if (!/^[0-9a-f]{72}$/i.test(balanceId)) return null;
  const { created } = await readHistory(balanceId);
  const tx = created?.transaction;
  if (!tx || tx.memo_type !== "text") return null;
  return typeof tx.memo === "string" ? tx.memo : null;
}

export type WaitingBalance = {
  balanceId: string;
  amount: string;
  expiresAt: string | null;
};

/**
 * Everything still outstanding that is addressed to one key.
 *
 * This is the inbox, and it is the reason a handle's key is derived from the
 * handle alone rather than from a per-send nonce: Horizon can be asked for
 * every claimable balance naming a given claimant, so "what is waiting for
 * @alice" is one query against the ledger instead of a table someone has to
 * keep in step with it.
 *
 * Capped at one page. A recipient with more than twenty claims waiting can
 * collect twenty, and the rest are still there afterwards.
 */
export async function listForClaimant(
  claimantPublicKey: string,
  limit = 20,
): Promise<WaitingBalance[]> {
  const url =
    `${HORIZON_URL()}/claimable_balances` +
    `?claimant=${encodeURIComponent(claimantPublicKey)}&limit=${Math.min(limit, 50)}&order=desc`;

  let body: {
    _embedded?: { records?: (BalanceLike & { id?: string })[] };
  };
  try {
    const r = await fetch(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(HORIZON_TIMEOUT_MS()),
    });
    if (!r.ok) throw new Error(`horizon ${r.status}`);
    body = await r.json();
  } catch (err) {
    throw translate(err, "listForClaimant");
  }

  const records = body?._embedded?.records ?? [];
  return records
    .filter((b) => typeof b.id === "string")
    .map((b) => ({
      balanceId: b.id as string,
      amount: b.amount,
      expiresAt: expiryOf(b, null),
    }));
}

// ── the sweeper ────────────────────────────────────────────────────────────

/**
 * Every claim of ours whose deadline has passed and which nobody collected.
 *
 * This exists because the product's security argument was quietly false. The
 * comments in derive.ts leaned on claims being "open for hours or days before
 * the sender can reclaim", which is what makes a four-word passphrase
 * defensible. The ledger says otherwise: the recipient's claimant is
 * `predicateUnconditional`, so it never expires, and the deadline only makes
 * the *sender's* claimant satisfiable. Nothing swept. A link that leaked, or a
 * passphrase that was eventually guessed, stayed spendable forever.
 *
 * A sweep turns that argument back into a true one: after the deadline the
 * money comes home, and the window a leaked link is worth anything in is the
 * window the sender chose.
 */
export async function listReclaimable(limit = 50): Promise<
  { balanceId: string; amount: string; expiresAt: string | null }[]
> {
  const relayer = relayerKeypair().publicKey();
  const url =
    `${HORIZON_URL()}/claimable_balances/?claimant=${relayer}` +
    `&order=desc&limit=${Math.min(200, Math.max(1, limit))}`;

  let body: {
    _embedded?: {
      records?: (BalanceLike & { id?: string; amount?: string })[];
    };
  };
  try {
    const r = await fetch(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(HORIZON_TIMEOUT_MS()),
    });
    if (!r.ok) return [];
    body = await r.json();
  } catch {
    return [];
  }

  const now = Date.now();
  const due: { balanceId: string; amount: string; expiresAt: string | null }[] = [];
  for (const b of body?._embedded?.records ?? []) {
    if (!b.id) continue;
    const expiresAt = expiryOf(b, relayer);
    // No parsable deadline means we cannot show it is ours to take. Leave it:
    // a sweeper that guesses is a sweeper that takes a recipient's money.
    if (!expiresAt) continue;
    const at = Date.parse(expiresAt);
    if (!Number.isFinite(at) || at > now) continue;
    due.push({ balanceId: b.id, amount: b.amount ?? "0", expiresAt });
  }
  return due;
}

/**
 * Reclaim everything that is due, one at a time.
 *
 * Serial on purpose. Each return is a transaction from the relayer account,
 * and the queue in sequence.ts already serialises those; firing them together
 * would just fill the queue and start timing out. A sweep is not in a hurry.
 */
export async function sweepExpired(max = 25): Promise<{
  swept: { balanceId: string; amount: string; txHash: string }[];
  failed: { balanceId: string; reason: string }[];
}> {
  await assertNetwork();
  const due = (await listReclaimable()).slice(0, Math.max(0, max));
  const swept: { balanceId: string; amount: string; txHash: string }[] = [];
  const failed: { balanceId: string; reason: string }[] = [];

  for (const item of due) {
    try {
      const r = await returnToSender({ balanceId: item.balanceId });
      swept.push({ balanceId: item.balanceId, amount: item.amount, txHash: r.txHash });
    } catch (err) {
      // One bad entry must not end the sweep: the next one may be fine, and a
      // balance claimed by its recipient between listing and reclaiming is an
      // ordinary race, not a fault.
      failed.push({
        balanceId: item.balanceId,
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return { swept, failed };
}

// ── 5. sending from the sender's own wallet ────────────────────────────────
//
// The engine above spends a float this server holds the key to. That was the
// right shape while the product was a demo, and it is the wrong shape for
// mainnet: it means Courier holds everybody's money, and the sender has to
// trust the operator with it before anything can be sent at all.
//
// So the money now leaves the sender's own account, signed in their own
// wallet, and this server never has the key to it. What the relayer still
// does is the part a recipient cannot do for themselves:
//
//   * it sponsors the claimable balance's reserve, so the sender is charged
//     the amount they typed and not a satoshi of lock-up on top
//   * it pays for, and signs, the claim — the recipient has no XLM and cannot
//     pay a fee
//   * it is the last claimant, so the daily sweep can return an unclaimed
//     balance to the sender without the sender having to come back for it
//
// Two calls, because a human signs in between:
//
//   prepareSend   builds the transaction and hands it over unsigned
//   submitSend    takes back the wallet-signed envelope, checks it is still
//                 the transaction we built, co-signs and submits it
//
// The second one is the one that matters. The server's signature is what
// commits the relayer's reserve, so it is applied only after the envelope has
// been read operation by operation. A caller who edits the transaction in
// between gets it refused, not signed.

/** How long after the sender's own deadline the sweep may return a balance.
 *  The gap exists so the sender always has first refusal on their own money. */
const SWEEP_GRACE_SECONDS = 24 * 3600;

/** The longest a prepared transaction stays signable. Short, because our
 *  signature goes on it, and an envelope nobody submitted is one somebody can
 *  still submit later. */
const PREPARED_MAX_LIFETIME_SECONDS = 15 * 60;

/** An outstanding balance with three claimants locks three base reserves on
 *  whoever sponsors it, which here is always the relayer. */
const CLAIM_LOCK_3_XLM = 3 * BASE_RESERVE_XLM;

export type PreparedSend = {
  /** Unsigned, for the sender's wallet. */
  xdr: string;
  networkPassphrase: string;
  expiresAt: string;
  amount: string;
  recipientPublicKey: string;
};

/**
 * Build the send, for the sender's wallet to sign.
 *
 *   1. beginSponsoringFutureReserves(sponsoredId = sender)   source: relayer
 *   2. createClaimableBalance(amount, claimants)             source: sender
 *   3. endSponsoringFutureReserves()                         source: sender
 *
 * The envelope's source is the sender's own account, which is deliberate:
 * their sequence number, their fee, and no queue on any account of ours. The
 * relayer's single operation is the sponsorship, and its signature is not
 * applied here — it goes on in `submitSend`, after the envelope has been read
 * back.
 */
export async function prepareSend({
  senderPublicKey,
  amountXlm,
  expiresInHours,
  recipientPublicKey,
  memo,
}: {
  senderPublicKey: string;
  amountXlm: number | string;
  expiresInHours: number;
  recipientPublicKey: string;
  memo?: string;
}): Promise<PreparedSend> {
  await assertNetwork();
  const relayer = relayerKeypair();
  const value = formatAmount(amountXlm);

  if (senderPublicKey === relayer.publicKey()) {
    throw new ApiError("bad_request", "That account cannot send through Courier.", 400);
  }
  if (recipientPublicKey === senderPublicKey) {
    throw new ApiError("bad_request", "That would send the money to itself.", 400);
  }

  const [senderRead, relayerRead] = await Promise.allSettled([
    server().loadAccount(senderPublicKey),
    server().loadAccount(relayer.publicKey()),
  ]);

  if (senderRead.status === "rejected") {
    const status = (senderRead.reason as { response?: { status?: number } })?.response
      ?.status;
    if (status === 404) {
      throw new ApiError(
        "account_not_funded",
        "That wallet has no Stellar account yet. It needs a little XLM in it before it can send.",
        400,
        `sender ${senderPublicKey.slice(0, 6)}… missing on ${HORIZON_URL()}`,
      );
    }
    throw translate(senderRead.reason, "prepareSend: loadAccount(sender)");
  }
  const account = senderRead.value;

  // What the sender can actually spend, after their own reserves. The fee is
  // theirs too, so a wallet with exactly the amount and nothing over is a
  // wallet that cannot send it.
  const theirs = floatOf(account);
  const fee = (3 * Number(FEE_PER_OP())) / 1e7;
  if (theirs.spendableXlm < Number(value) + fee) {
    throw new ApiError(
      "insufficient_funds",
      `That is more than this wallet can send. It has ${theirs.spendableXlm.toFixed(2)} XLM spendable, and the fee comes out of it too.`,
      400,
      `sender spendable ${theirs.spendableXlm} < ${value} + fee`,
    );
  }

  if (relayerRead.status === "rejected") {
    const status = (relayerRead.reason as { response?: { status?: number } })?.response
      ?.status;
    if (status === 404) {
      throw new ApiError(
        "server_misconfigured",
        "The Courier relayer account does not exist on this network.",
        503,
        `relayer ${relayer.publicKey()} missing on ${HORIZON_URL()}`,
      );
    }
    throw translate(relayerRead.reason, "prepareSend: loadAccount(relayer)");
  }

  // The relayer is not paying the amount, but it is committing to two things
  // it must be able to afford: this balance's reserve while it is outstanding,
  // and the recipient's account reserve when it is claimed. The floor on top
  // of that is the margin kept for every claim already outstanding, each of
  // which still has a collection to pay for.
  const ours = floatOf(relayerRead.value);
  const committed = Math.max(
    CLAIM_LOCK_3_XLM + CLAIM_LOCK_XLM,
    MIN_RELAYER_FLOAT_XLM(),
  );
  if (ours.spendableXlm < committed) {
    throw new ApiError(
      "insufficient_funds",
      "Courier cannot open a claim right now. Nothing left your wallet.",
      503,
      `relayer spendable ${ours.spendableXlm} < ${committed}`,
    );
  }

  const deadline = Math.floor(Date.now() / 1000) + Math.round(expiresInHours * 3600);
  const builder = new TransactionBuilder(account, {
    fee: FEE_PER_OP(),
    networkPassphrase: NETWORK_PASSPHRASE(),
  })
    .addOperation(
      Operation.beginSponsoringFutureReserves({
        sponsoredId: senderPublicKey,
        source: relayer.publicKey(),
      }),
    )
    .addOperation(
      Operation.createClaimableBalance({
        asset: Asset.native(),
        amount: value,
        claimants: claimantsFor({
          recipientPublicKey,
          senderPublicKey,
          relayerPublicKey: relayer.publicKey(),
          deadline,
        }),
        source: senderPublicKey,
      }),
    )
    .addOperation(Operation.endSponsoringFutureReserves({ source: senderPublicKey }))
    .setTimeout(TX_TIMEOUT_SECONDS);

  if (memo) builder.addMemo(Memo.text(memo));

  return {
    xdr: builder.build().toXDR(),
    networkPassphrase: NETWORK_PASSPHRASE(),
    expiresAt: new Date(deadline * 1000).toISOString(),
    amount: value,
    recipientPublicKey,
  };
}

/** The three people who may end up with this money, in the order the ledger
 *  will hold them: the recipient at any time, the sender once their window
 *  closes, and the sweep a day after that. */
function claimantsFor({
  recipientPublicKey,
  senderPublicKey,
  relayerPublicKey,
  deadline,
}: {
  recipientPublicKey: string;
  senderPublicKey: string;
  relayerPublicKey: string;
  deadline: number;
}): Claimant[] {
  return [
    new Claimant(recipientPublicKey, Claimant.predicateUnconditional()),
    new Claimant(
      senderPublicKey,
      Claimant.predicateNot(Claimant.predicateBeforeAbsoluteTime(String(deadline))),
    ),
    new Claimant(
      relayerPublicKey,
      Claimant.predicateNot(
        Claimant.predicateBeforeAbsoluteTime(String(deadline + SWEEP_GRACE_SECONDS)),
      ),
    ),
  ];
}

/**
 * Take back the wallet-signed envelope, check it is still ours, co-sign and
 * submit it.
 *
 * Everything in `inspectSend` exists because this function is about to put the
 * relayer's signature on a transaction a stranger handed it. The sponsorship
 * operation is the relayer committing a reserve out of its own balance, so an
 * envelope that has been edited in between — a different sponsored account, a
 * fourth operation, somebody else's claimable balance — must be refused before
 * the signature goes on, not after the ledger applies it.
 *
 * The amount is *not* on that list of worries: it is the sender's own money
 * leaving the sender's own account, and they signed for it. What is checked
 * about the amount is only that it is within the cap this deployment set.
 */
export async function submitSend({
  signedXdr,
}: {
  signedXdr: string;
}): Promise<CreatedClaim & { senderPublicKey: string }> {
  await assertNetwork();
  const relayer = relayerKeypair();

  let tx: Transaction;
  try {
    const parsed = TransactionBuilder.fromXDR(signedXdr, NETWORK_PASSPHRASE());
    if (!("operations" in parsed)) throw new Error("fee bump");
    tx = parsed as Transaction;
  } catch {
    // A transaction built for the other network parses as rubbish here, and
    // that is the likeliest cause by far: a wallet left on testnet.
    throw new ApiError(
      "wrong_network",
      `Your wallet signed that on the wrong network. Switch it to ${NETWORK() === "public" ? "Mainnet" : "Testnet"} and try again.`,
      400,
    );
  }

  const shape = inspectSend(tx, relayer.publicKey());

  tx.sign(relayer);
  const hash = hashOf(tx);

  let res: Submitted;
  try {
    res = submittedFrom(await server().submitTransaction(tx));
  } catch (err) {
    const failure = readFailure(err);
    if (failure.transactionCode === "tx_bad_auth" || failure.transactionCode === "tx_bad_auth_extra") {
      throw new ApiError(
        "bad_request",
        "Your wallet's signature was not accepted. Try sending again.",
        400,
        `submitSend: ${failure.transactionCode}`,
      );
    }
    const what = verdictFor(failure);
    if (what === "reconcile" || what === "retry_same") {
      res = await reconcile(tx, hash, "submitSend");
    } else {
      throw translate(err, "submitSend");
    }
  }

  const result = xdr.TransactionResult.fromXDR(res.result_xdr, "base64");
  // Operation 1, not 0: the sponsorship goes first.
  const balanceId = getClaimableBalanceIdFromResult(result, 1);

  return {
    balanceId,
    recipientPublicKey: shape.recipientPublicKey,
    senderPublicKey: shape.senderPublicKey,
    txHash: res.hash,
    expiresAt: new Date(shape.deadline * 1000).toISOString(),
    feeChargedStroops: res.feeChargedStroops,
    amount: shape.amount,
  };
}

type SendShape = {
  senderPublicKey: string;
  recipientPublicKey: string;
  amount: string;
  deadline: number;
  memo: string | null;
};

/**
 * Read a signed envelope and either describe it or refuse it.
 *
 * Written as a list of flat refusals rather than a schema because each one is
 * a different thing somebody might try, and the reason wants saying next to
 * the check.
 *
 * Exported for its tests, which are the point: this is the function that
 * decides whether the relayer signs, so every refusal in it has a test that
 * builds the envelope it refuses. See stellar.inspect.test.ts.
 */
export function inspectSend(tx: Transaction, relayerPublicKey: string): SendShape {
  const no = (why: string) =>
    new ApiError(
      "not_the_transaction",
      "That is not the transaction Courier prepared. Nothing was sent.",
      400,
      `inspectSend: ${why}`,
    );

  const sender = tx.source;
  if (sender === relayerPublicKey) throw no("envelope sourced by the relayer");
  if (tx.operations.length !== 3) throw no(`${tx.operations.length} operations`);

  // The relayer's own operation, and the only one it signs for. `sponsoredId`
  // has to be the sender: a sponsorship aimed anywhere else is the relayer
  // paying a stranger's reserves.
  const [begin, create, end] = tx.operations;
  if (begin.type !== "beginSponsoringFutureReserves") throw no(`op0 is ${begin.type}`);
  if (begin.source !== relayerPublicKey) throw no("op0 is not sourced by the relayer");
  if (begin.sponsoredId !== sender) throw no("op0 sponsors somebody other than the sender");

  if (create.type !== "createClaimableBalance") throw no(`op1 is ${create.type}`);
  if (create.source !== sender) throw no("op1 is not sourced by the sender");
  if (!Asset.native().equals(create.asset)) throw no("op1 is not XLM");

  if (end.type !== "endSponsoringFutureReserves") throw no(`op2 is ${end.type}`);
  if (end.source !== sender) throw no("op2 is not sourced by the sender");

  // Anything beyond three operations would be sponsored by the same sandwich,
  // so the count above is load-bearing, and so is this: the sandwich must
  // close in this transaction.
  const amount = Number((create as { amount: string }).amount);
  if (!Number.isFinite(amount) || amount <= 0) throw no("amount is not a number");
  if (amount > MAX_SEND_XLM()) throw no(`amount ${amount} over the cap`);

  const claimants = (create as { claimants: Claimant[] }).claimants ?? [];
  if (claimants.length !== 3) throw no(`${claimants.length} claimants`);

  const recipient = claimants[0].destination;
  if (!/^G[A-Z2-7]{55}$/.test(recipient)) throw no("first claimant is not an address");
  if (!isUnconditional(claimants[0])) throw no("first claimant is conditional");

  if (claimants[1].destination !== sender) throw no("second claimant is not the sender");
  const deadline = notBeforeOf(claimants[1]);
  if (deadline === null) throw no("second claimant has no deadline");

  if (claimants[2].destination !== relayerPublicKey) throw no("third claimant is not the relayer");
  const sweepAt = notBeforeOf(claimants[2]);
  if (sweepAt === null) throw no("third claimant has no deadline");

  const now = Math.floor(Date.now() / 1000);
  if ((deadline as number) <= now) throw no("deadline already passed");
  if ((deadline as number) > now + 31 * 24 * 3600) throw no("deadline more than a month out");
  // The sweep must come after the sender's own window, or the operator could
  // take a balance back before the person it belongs to has had their turn.
  if ((sweepAt as number) < (deadline as number) + SWEEP_GRACE_SECONDS - 120) {
    throw no("sweep claimant is earlier than the grace period");
  }

  // Our signature should not outlive the attempt it was given for.
  const maxTime = Number(tx.timeBounds?.maxTime ?? 0);
  if (!maxTime) throw no("no time bounds");
  if (maxTime > now + PREPARED_MAX_LIFETIME_SECONDS) throw no("time bounds too far out");
  if (maxTime <= now) {
    throw new ApiError(
      "bad_request",
      "That took too long to sign and has expired. Send it again.",
      400,
      "inspectSend: expired",
    );
  }

  let memo: string | null = null;
  if (tx.memo.type !== "none") {
    if (tx.memo.type !== "text") throw no(`memo is ${tx.memo.type}`);
    // A parsed text memo's value is bytes, not a string, and `String()` on a
    // Uint8Array gives "120,124,97…" rather than the text. Decoded, not
    // stringified.
    const raw = tx.memo.value as string | Uint8Array;
    memo = typeof raw === "string" ? raw : Buffer.from(raw).toString("utf8");
    if (!/^x\|[a-z0-9_]{1,15}$/.test(memo)) throw no("memo is not a handle label");
  }

  return {
    senderPublicKey: sender,
    recipientPublicKey: recipient,
    amount: formatAmount((create as { amount: string }).amount),
    deadline: deadline as number,
    memo,
  };
}

/** True when this claimant may take the money at any time. */
function isUnconditional(claimant: Claimant): boolean {
  return claimant.predicate.type === "claimPredicateUnconditional";
}

/**
 * The absolute time a `NOT(BEFORE_ABSOLUTE_TIME(t))` predicate waits for, in
 * seconds, or null if the predicate is any other shape.
 *
 * Read off the XDR rather than trusted from the caller, because this is the
 * number that decides when a balance may be taken back and by whom.
 */
function notBeforeOf(claimant: Claimant): number | null {
  const outer = claimant.predicate;
  if (outer.type !== "claimPredicateNot") return null;
  const inner = outer.notPredicate;
  if (!inner || inner.type !== "claimPredicateBeforeAbsoluteTime") return null;
  const at = Number(inner.absBefore);
  return Number.isFinite(at) ? at : null;
}

// ── 6. finding a claim from the eight characters in its URL ────────────────

/**
 * Resolve an 8-character code to a full balance id, off the ledger.
 *
 * Every claim Courier opens has its reserve sponsored by the relayer, which
 * makes `claimable_balances?sponsor=<relayer>` the complete list of claims
 * this deployment has outstanding — an index nobody had to build and nobody
 * has to keep. The code is matched against it.
 *
 * Resolved codes are cached because the answer can never change: a balance id
 * is derived from the transaction that created it, and the entry it names is
 * either there or gone forever. The claim screen polls, so this saves the
 * ledger a question it has already answered.
 *
 * A claim that has already been collected or returned is gone from that list,
 * because the entry it named is gone from the ledger. For those there is a
 * second index, and it is a nice accident of the design: the relayer is a
 * claimant on every Courier claim, so Horizon has filed a
 * `claimable_balance_claimant_created` effect against the relayer's account
 * for every claim this deployment ever opened, each carrying the balance id.
 * That history does not expire when the balance does, which is what lets a
 * collected link still say "already collected" rather than "no such link".
 *
 * Returns null only when neither index has it.
 */
const codeCache = new Map<string, string>();
const CODE_SCAN_PAGES = 5;
const CODE_SCAN_LIMIT = 200;

export async function resolveClaimCode(code: string): Promise<string | null> {
  const wanted = code.toLowerCase();
  const known = codeCache.get(wanted);
  if (known) return known;

  const relayer = relayerKeypair().publicKey();
  let page: Horizon.ServerApi.CollectionPage<Horizon.ServerApi.ClaimableBalanceRecord>;
  try {
    page = await server()
      .claimableBalances()
      .sponsor(relayer)
      .order("desc")
      .limit(CODE_SCAN_LIMIT)
      .call();
  } catch (err) {
    throw translate(err, "resolveClaimCode");
  }

  for (let seen = 0; seen < CODE_SCAN_PAGES; seen += 1) {
    const records = page.records ?? [];
    if (records.length === 0) break;

    for (const record of records) {
      const id = String(record.id).toLowerCase();
      // Cache every id the scan walks past, not only the one asked for: the
      // page was paid for either way, and the next claim screen to open is
      // likely to be one of them.
      codeCache.set(id.slice(8, 16), id);
    }

    const hit = codeCache.get(wanted);
    if (hit) return hit;

    if (records.length < CODE_SCAN_LIMIT) break;
    try {
      page = await page.next();
    } catch (err) {
      throw translate(err, "resolveClaimCode: next page");
    }
  }

  return resolveFromHistory(wanted, relayer);
}

/**
 * The second index: the relayer's own effects.
 *
 * Read with `fetch` rather than through the SDK for the same reason
 * `readHistory` is — one bounded request, and the SDK's effect types do not
 * carry `balance_id` without a cast anyway.
 */
async function resolveFromHistory(
  code: string,
  relayer: string,
): Promise<string | null> {
  let url =
    `${HORIZON_URL()}/accounts/${relayer}/effects` +
    `?order=desc&limit=${CODE_SCAN_LIMIT}`;

  for (let page = 0; page < CODE_SCAN_PAGES; page += 1) {
    let body: {
      _embedded?: { records?: { type?: string; balance_id?: string }[] };
      _links?: { next?: { href?: string } };
    };
    try {
      const r = await fetch(url, {
        cache: "no-store",
        signal: AbortSignal.timeout(HORIZON_TIMEOUT_MS()),
      });
      if (!r.ok) return null;
      body = await r.json();
    } catch {
      return null;
    }

    const records = body?._embedded?.records ?? [];
    if (records.length === 0) return null;

    for (const effect of records) {
      if (effect.type !== "claimable_balance_claimant_created") continue;
      const id = String(effect.balance_id ?? "").toLowerCase();
      if (!/^[0-9a-f]{72}$/.test(id)) continue;
      codeCache.set(id.slice(8, 16), id);
    }

    const hit = codeCache.get(code);
    if (hit) return hit;

    const next = body?._links?.next?.href;
    if (!next || records.length < CODE_SCAN_LIMIT) return null;
    url = next;
  }

  return null;
}

/**
 * Accept either spelling of a claim in a URL: the full balance id, as every
 * link made before this change carries, or the eight-character code.
 *
 * `hint` is the full id when the caller has it — a link claim's fragment
 * carries it — which turns the lookup into a check and costs the ledger
 * nothing. A hint that does not match the code is ignored rather than
 * trusted: it is the one part of the URL a stranger can edit.
 */
export async function balanceIdFrom(
  value: string,
  hint?: string | null,
): Promise<string | null> {
  const given = value.toLowerCase();
  if (/^[0-9a-f]{72}$/.test(given)) return given;
  if (!/^[0-9a-f]{8}$/.test(given)) return null;

  if (hint) {
    const full = hint.toLowerCase();
    if (/^[0-9a-f]{72}$/.test(full) && full.slice(8, 16) === given) {
      codeCache.set(given, full);
      return full;
    }
  }

  return resolveClaimCode(given);
}

/**
 * What a connected wallet holds, as the send screen shows it.
 *
 * Read on this side rather than in the browser, so the Horizon URL and the
 * network stay one piece of server configuration instead of two. It is a
 * public read either way — anyone can ask the ledger about any account — so
 * there is nothing here to protect, only something to keep consistent.
 *
 * `spendableXlm` is the number that matters and the reason this is not just
 * "balance": an account's own minimum balance is not spendable, and showing a
 * sender 1.0 XLM they cannot send is how a product earns a failed transaction.
 */
export async function walletFloat(publicKey: string): Promise<{
  exists: boolean;
  balanceXlm: number;
  spendableXlm: number;
  /** The most that could go into one claim right now: what is spendable, less
   *  the fee. The claim's own reserve is sponsored by the relayer. */
  sendableXlm: number;
}> {
  if (!/^G[A-Z2-7]{55}$/.test(publicKey)) {
    throw new ApiError("bad_request", "That is not a Stellar address.", 400);
  }
  await assertNetwork();

  try {
    const account = await server().loadAccount(publicKey);
    const float = floatOf(account);
    const fee = (3 * Number(FEE_PER_OP())) / 1e7;
    return {
      exists: true,
      balanceXlm: float.balanceXlm,
      spendableXlm: float.spendableXlm,
      sendableXlm: Math.max(0, float.spendableXlm - fee),
    };
  } catch (err) {
    const status = (err as { response?: { status?: number } })?.response?.status;
    if (status === 404) {
      // Not an error: a wallet whose address has never been funded. The screen
      // says so and tells them what it needs.
      return { exists: false, balanceXlm: 0, spendableXlm: 0, sendableXlm: 0 };
    }
    throw translate(err, "walletFloat");
  }
}
