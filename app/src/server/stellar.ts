import "server-only";

import {
  Asset,
  Claimant,
  Horizon,
  Keypair,
  Operation,
  TransactionBuilder,
  getClaimableBalanceIdFromResult,
  xdr,
} from "@stellar/stellar-sdk";

import { ApiError } from "./errors";
import {
  FEE_PER_OP,
  HORIZON_URL,
  MIN_SENDER_FLOAT_XLM,
  NETWORK_PASSPHRASE,
  relayerKeypair,
  senderKeypair,
} from "./config";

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
 */

const TX_TIMEOUT_SECONDS = 180;

/** Testnet and pubnet both sit at 0.5 XLM. Read from the ledger if that ever
 *  stops being true; it is only used for the "can we afford this" pre-checks. */
const BASE_RESERVE_XLM = 0.5;

/** An outstanding claimable balance raises the sender's own minimum balance by
 *  two base reserves, measured in the reference engine (`npm run probe:reserve`).
 *  Denominated in XLM whatever the claim's asset is. */
const CLAIM_LOCK_XLM = 2 * BASE_RESERVE_XLM;

function server(): Horizon.Server {
  const url = HORIZON_URL();
  return new Horizon.Server(url, { allowHttp: url.startsWith("http://") });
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

  return new ApiError(
    "network",
    "The Stellar network rejected that. Nothing was moved.",
    502,
    detail,
  );
}

async function submit(tx: Parameters<Horizon.Server["submitTransaction"]>[0], context: string) {
  try {
    return await server().submitTransaction(tx);
  } catch (err) {
    const api = translate(err, context);
    console.error("[courier]", api.code, api.detail ?? api.message);
    throw api;
  }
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
export async function readFloat(publicKey: string): Promise<Float> {
  try {
    const a = await server().loadAccount(publicKey);
    const balance = Number(
      a.balances.find((b) => b.asset_type === "native")?.balance ?? "0",
    );
    const entries =
      2 +
      Number(a.subentry_count ?? 0) +
      Number(a.num_sponsoring ?? 0) -
      Number(a.num_sponsored ?? 0);
    const minimum = Math.max(1, entries) * BASE_RESERVE_XLM;
    return {
      publicKey,
      balanceXlm: balance,
      spendableXlm: Math.max(0, balance - minimum),
      exists: true,
    };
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
}: {
  amountXlm: number | string;
  expiresInHours: number;
  recipientPublicKey: string;
}): Promise<CreatedClaim> {
  const value = formatAmount(amountXlm);
  const sender = senderKeypair();
  const srv = server();

  // Fail before touching the ledger if the float cannot cover the send plus
  // the reserve the outstanding claim will lock.
  const float = await readFloat(sender.publicKey());
  if (!float.exists) {
    throw new ApiError(
      "server_misconfigured",
      "The Courier sending account does not exist on this network.",
      503,
      `sender ${sender.publicKey()} missing on ${HORIZON_URL()}`,
    );
  }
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

  const deadline =
    Math.floor(Date.now() / 1000) + Math.round(expiresInHours * 3600);

  const claimants = [
    new Claimant(recipientPublicKey, Claimant.predicateUnconditional()),
    new Claimant(
      sender.publicKey(),
      Claimant.predicateNot(Claimant.predicateBeforeAbsoluteTime(String(deadline))),
    ),
  ];

  const account = await srv.loadAccount(sender.publicKey());
  const tx = new TransactionBuilder(account, {
    fee: FEE_PER_OP(),
    networkPassphrase: NETWORK_PASSPHRASE(),
  })
    .addOperation(
      Operation.createClaimableBalance({
        asset: Asset.native(),
        amount: value,
        claimants,
      }),
    )
    .setTimeout(TX_TIMEOUT_SECONDS)
    .build();

  tx.sign(sender);
  const res = await submit(tx, "createClaim");

  // The balance id is derived from the creating transaction, so it cannot be
  // known before submission — it has to be parsed back out of the result XDR.
  const result = xdr.TransactionResult.fromXDR(res.result_xdr, "base64");
  const balanceId = getClaimableBalanceIdFromResult(result, 0);

  return {
    balanceId,
    recipientPublicKey,
    txHash: res.hash,
    expiresAt: new Date(deadline * 1000).toISOString(),
    feeChargedStroops: String(
      (res as unknown as { fee_charged?: string }).fee_charged ?? "",
    ),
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
  const relayer = relayerKeypair();
  const srv = server();

  const balance = await loadBalance(balanceId);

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

  const relayerFloat = await readFloat(relayer.publicKey());
  if (!relayerFloat.exists) {
    throw new ApiError(
      "server_misconfigured",
      "The Courier relayer account does not exist on this network.",
      503,
      `relayer ${relayer.publicKey()} missing on ${HORIZON_URL()}`,
    );
  }
  // The relayer must be able to lock one account reserve (2 x base) plus fees.
  if (relayerFloat.spendableXlm < CLAIM_LOCK_XLM + 0.01) {
    throw new ApiError(
      "insufficient_funds",
      "Courier cannot open an account for you right now. The money is still waiting on your link.",
      503,
      `relayer spendable ${relayerFloat.spendableXlm} < ${CLAIM_LOCK_XLM}`,
    );
  }

  const existing = await srv.loadAccount(recipient.publicKey()).catch(() => null);
  const account = await srv.loadAccount(relayer.publicKey());

  const builder = new TransactionBuilder(account, {
    fee: FEE_PER_OP(),
    networkPassphrase: NETWORK_PASSPHRASE(),
  });

  const operations: string[] = [];

  if (!existing) {
    builder.addOperation(
      Operation.beginSponsoringFutureReserves({
        sponsoredId: recipient.publicKey(),
        source: relayer.publicKey(),
      }),
    );
    operations.push("beginSponsoringFutureReserves (src: relayer)");

    builder.addOperation(
      Operation.createAccount({
        destination: recipient.publicKey(),
        startingBalance: "0",
        source: relayer.publicKey(),
      }),
    );
    operations.push("createAccount startingBalance=0 (src: relayer)");

    builder.addOperation(
      Operation.endSponsoringFutureReserves({ source: recipient.publicKey() }),
    );
    operations.push("endSponsoringFutureReserves (src: recipient)");
  }

  builder.addOperation(
    Operation.claimClaimableBalance({
      balanceId,
      source: recipient.publicKey(),
    }),
  );
  operations.push("claimClaimableBalance (src: recipient)");

  const tx = builder.setTimeout(TX_TIMEOUT_SECONDS).build();

  // Relayer for the envelope and its own operations, recipient for theirs.
  tx.sign(relayer, recipient);

  const res = await submit(tx, "claimFunds");

  return {
    recipientPublicKey: recipient.publicKey(),
    amount: balance.amount,
    txHash: res.hash,
    operations,
    feeChargedStroops: String(
      (res as unknown as { fee_charged?: string }).fee_charged ?? "",
    ),
    accountCreated: !existing,
  };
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
  const sender = senderKeypair();
  const srv = server();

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

  const account = await srv.loadAccount(sender.publicKey());
  const tx = new TransactionBuilder(account, {
    fee: FEE_PER_OP(),
    networkPassphrase: NETWORK_PASSPHRASE(),
  })
    .addOperation(Operation.claimClaimableBalance({ balanceId }))
    .setTimeout(TX_TIMEOUT_SECONDS)
    .build();

  tx.sign(sender);
  const res = await submit(tx, "reclaim");

  return {
    txHash: res.hash,
    feeChargedStroops: String(
      (res as unknown as { fee_charged?: string }).fee_charged ?? "",
    ),
  };
}

// ── 4. status ──────────────────────────────────────────────────────────────

export type ClaimState = "pending" | "claimed" | "reclaimed" | "missing";

export type ClaimStatus = {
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
    return { state: "missing", amount: "0", expiresAt: null };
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
    return { state: "missing", amount: "0", expiresAt: null };
  }

  return {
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
  const url = `${HORIZON_URL()}/claimable_balances/${balanceId}/operations?order=desc&limit=20`;
  try {
    const r = await fetch(url, { cache: "no-store" });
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
