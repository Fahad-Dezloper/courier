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

import { ApiError } from "./errors";
import {
  DAILY_BUDGET_XLM,
  FEE_CAP_PER_OP,
  FEE_PER_OP,
  HORIZON_TIMEOUT_MS,
  HORIZON_URL,
  MIN_SENDER_FLOAT_XLM,
  NETWORK,
  NETWORK_PASSPHRASE,
  type StellarNetwork,
  SEQUENCE_WAIT_MS,
  SUBMIT_ATTEMPTS,
  relayerKeypair,
  senderKeypair,
} from "./config";
import { backoffMs, nextFee, readFailure, verdict } from "./retry";
import { acquire, queueDepth, type Lease } from "./sequence";
import { takeChannel } from "./channels";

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

/**
 * Lock `amount` XLM into a claimable balance with two claimants:
 *
 *   recipient (the derived split-key account)  UNCONDITIONAL
 *   sender                                     NOT(BEFORE_ABSOLUTE_TIME(deadline))
 *
 * The second claimant is not optional. Without it, a link nobody opens
 * destroys the money permanently — there is no other route back.
 */
export async function createClaim({
  amountXlm,
  expiresInHours,
  recipientPublicKey,
  memo,
}: {
  amountXlm: number | string;
  expiresInHours: number;
  recipientPublicKey: string;
  /**
   * A text memo on the creating transaction, 28 bytes at most.
   *
   * Used by handle sends to label a claim `x|alice`, so the claim screen can
   * say whose money it is. It is a label and not a credential: what authorises
   * a claim is holding a key that appears in the balance's claimant list, and
   * no memo can put one there.
   */
  memo?: string;
}): Promise<CreatedClaim> {
  await assertNetwork();
  const value = formatAmount(amountXlm);
  const sender = senderKeypair();

  // One read, two jobs: the float check below and the sequence number the
  // envelope is built on. They used to be two separate loads of the same
  // account.
  const account = await server()
    .loadAccount(sender.publicKey())
    .catch((err: unknown) => {
      const status = (err as { response?: { status?: number } })?.response?.status;
      if (status === 404) return null;
      throw translate(err, "createClaim: loadAccount(sender)");
    });

  if (!account) {
    throw new ApiError(
      "server_misconfigured",
      "The Courier sending account does not exist on this network.",
      503,
      `sender ${sender.publicKey()} missing on ${HORIZON_URL()}`,
    );
  }
  const float = floatOf(account);
  // Two floors. The first is arithmetic: the claim itself plus the reserve it
  // locks while it is outstanding. The second is policy: stop spending at all
  // once the float is low, so the last of it is not scattered across links
  // that the relayer then cannot afford to redeem.
  const needed = Number(value) + CLAIM_LOCK_XLM;
  if (float.spendableXlm < needed || float.spendableXlm < MIN_SENDER_FLOAT_XLM()) {
    throw new ApiError(
      "insufficient_funds",
      "The Courier float cannot cover that right now. Nothing was charged.",
      503,
      `spendable ${float.spendableXlm} < max(${needed}, floor ${MIN_SENDER_FLOAT_XLM()})`,
    );
  }

  // The third floor, and the only one a caller cannot get around: what this
  // account has already sent today, read off the ledger. The per-IP limit
  // above it is a speed bump — it lives in memory, dies with the instance, and
  // a home IPv6 connection owns more addresses than it can count. This one is
  // arithmetic on public history, so scaling out does not raise it.
  const budget = DAILY_BUDGET_XLM();
  const spent = await spentTodayXLM(sender.publicKey());
  if (spent + Number(value) > budget) {
    throw new ApiError(
      "rate_limited",
      "Courier has sent as much as it sends in a day. Nothing was charged. Try again tomorrow.",
      503,
      `daily budget: ${spent} + ${value} > ${budget} XLM`,
    );
  }

  const deadline =
    Math.floor(Date.now() / 1000) + Math.round(expiresInHours * 3600);

  const claimants = [
    new Claimant(recipientPublicKey, Claimant.predicateUnconditional()),
    new Claimant(
      sender.publicKey(),
      Claimant.predicateNot(Claimant.predicateBeforeAbsoluteTime(String(deadline))),
    ),
  ];

  const res = await send({
    context: "createClaim",
    sourceKey: sender.publicKey(),
    account,
    prepare: (source, feePerOp) => {
      const builder = new TransactionBuilder(source, {
        fee: feePerOp,
        networkPassphrase: NETWORK_PASSPHRASE(),
      })
        .addOperation(
          Operation.createClaimableBalance({
            asset: Asset.native(),
            amount: value,
            claimants,
            // Explicit, because the envelope's source is a channel account
            // when one is configured. The money leaves the sender either way.
            source: sender.publicKey(),
          }),
        )
        .setTimeout(TX_TIMEOUT_SECONDS);

      if (memo) builder.addMemo(Memo.text(memo));

      const tx = builder.build();
      tx.sign(sender);
      return tx;
    },
  });

  // The balance id is derived from the creating transaction, so it cannot be
  // known before submission — it has to be parsed back out of the result XDR.
  const result = xdr.TransactionResult.fromXDR(res.result_xdr, "base64");
  const balanceId = getClaimableBalanceIdFromResult(result, 0);

  return {
    balanceId,
    recipientPublicKey,
    txHash: res.hash,
    expiresAt: new Date(deadline * 1000).toISOString(),
    feeChargedStroops: res.feeChargedStroops,
    amount: value,
  };
}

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

// ── 3. reclaim ─────────────────────────────────────────────────────────────

/**
 * The sender pulls the money back. Only succeeds once the deadline predicate
 * on the sender's claimant has become satisfiable, and "once" means by ledger
 * close time rather than wall clock, so a reclaim submitted on the second can
 * still be refused with `op_cannot_claim`.
 */
export async function reclaim({ balanceId }: { balanceId: string }): Promise<{
  txHash: string;
  feeChargedStroops: string;
}> {
  await assertNetwork();
  const sender = senderKeypair();

  const balance = await loadBalance(balanceId);
  const expiresAt = expiryOf(balance, sender.publicKey());
  if (expiresAt && Date.parse(expiresAt) > Date.now()) {
    // The reference engine notes that it burns a fee to learn this. Reading
    // the predicate first is cheaper.
    throw new ApiError(
      "not_expired_yet",
      "This link has not expired yet, so the money is still the recipient's to collect.",
      409,
    );
  }

  const res = await send({
    context: "reclaim",
    sourceKey: sender.publicKey(),
    prepare: (source, feePerOp) => {
      const tx = new TransactionBuilder(source, {
        fee: feePerOp,
        networkPassphrase: NETWORK_PASSPHRASE(),
      })
        .addOperation(
          Operation.claimClaimableBalance({
            balanceId,
            // Explicit for the same reason as in createClaim: the money comes
            // back to the sender, whoever sourced the envelope.
            source: sender.publicKey(),
          }),
        )
        .setTimeout(TX_TIMEOUT_SECONDS)
        .build();
      tx.sign(sender);
      return tx;
    },
  });

  return {
    txHash: res.hash,
    feeChargedStroops: res.feeChargedStroops,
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

  let sender: string | null = null;
  try {
    sender = senderKeypair().publicKey();
  } catch {
    /* status is readable without the sender key; we just cannot label it */
  }

  try {
    const b = await server().claimableBalances().claimableBalance(balanceId).call();
    return {
      network: NETWORK(),
      state: "pending",
      amount: b.amount,
      expiresAt: expiryOf(b as unknown as BalanceLike, sender),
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

  return {
    network: NETWORK(),
    state: history.claim.source_account === sender ? "reclaimed" : "claimed",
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
      const op = await findClaimOperation(balanceId);
      if (op) {
        let sender: string | null = null;
        try {
          sender = senderKeypair().publicKey();
        } catch {
          /* unlabelled */
        }
        throw op.source_account === sender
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
/**
 * How much XLM this account has locked into new claims in the last 24 hours,
 * read off the ledger.
 *
 * This is the cap that holds. Every other limit in the product lives in a
 * `Map` in one serverless instance's memory: it resets on a cold start, it is
 * multiplied by however many instances the traffic provokes, and the per-IP
 * key is free to change. The ledger is none of those things. A caller cannot
 * forge an operation they did not submit, cannot un-submit one they did, and
 * cannot get a second budget by arriving on a second instance.
 *
 * It costs one extra Horizon read per send, which is the right price.
 *
 * Fails CLOSED: if Horizon cannot be read, this reports the full budget as
 * already spent, so an outage stops the money rather than freeing it. An
 * unauthenticated endpoint that spends real float must not treat "I could not
 * check" as "go ahead".
 */
export async function spentTodayXLM(publicKey: string): Promise<number> {
  const since = Date.now() - 24 * 3600 * 1000;
  let url =
    `${HORIZON_URL()}/accounts/${publicKey}/operations` +
    `?order=desc&limit=200&include_failed=false`;
  let total = 0;

  // Bounded: 200 operations a page, at most five pages. A thousand operations
  // is far more than a day's traffic at any budget this product sets, and the
  // loop must not become unbounded work on an endpoint anyone can call.
  for (let page = 0; page < 5; page += 1) {
    let body: {
      _embedded?: { records?: (BalanceOperation & { created_at?: string })[] };
      _links?: { next?: { href?: string } };
    };
    try {
      const r = await fetch(url, {
        cache: "no-store",
        signal: AbortSignal.timeout(HORIZON_TIMEOUT_MS()),
      });
      if (!r.ok) return DAILY_BUDGET_XLM();
      body = await r.json();
    } catch {
      return DAILY_BUDGET_XLM();
    }

    const records = body?._embedded?.records ?? [];
    if (records.length === 0) return total;

    for (const op of records) {
      const at = op.created_at ? Date.parse(op.created_at) : NaN;
      // Descending order, so the first record older than the window ends it.
      if (Number.isFinite(at) && at < since) return total;
      if (op.type === "create_claimable_balance") {
        const amount = Number(op.amount);
        if (Number.isFinite(amount)) total += amount;
      }
    }

    const next = body?._links?.next?.href;
    if (!next || records.length < 200) return total;
    url = next;
  }
  return total;
}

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

async function findClaimOperation(balanceId: string): Promise<BalanceOperation | null> {
  return (await readHistory(balanceId)).claim;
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
  let sender: string | null = null;
  try {
    sender = senderKeypair().publicKey();
  } catch {
    /* the deadline is unreadable without knowing which claimant is ours */
  }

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
      expiresAt: expiryOf(b, sender),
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
  const sender = senderKeypair().publicKey();
  const url =
    `${HORIZON_URL()}/claimable_balances/?claimant=${sender}` +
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
    const expiresAt = expiryOf(b, sender);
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
 * Serial on purpose. Each reclaim is a transaction from the sender account,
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
      const r = await reclaim({ balanceId: item.balanceId });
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
