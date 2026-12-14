/**
 * ───────────────────────────────────────────────────────────────────────────
 * SUBMISSION POLICY
 * ───────────────────────────────────────────────────────────────────────────
 *
 * What to do when Horizon refuses, or fails to answer, a transaction we tried
 * to submit. This is the half of the engine that decides; `stellar.ts` is the
 * half that acts.
 *
 * It is deliberately a pure module: no imports, no network, no `server-only`,
 * nothing from config. That is what lets `retry.test.ts` run it under
 * `node --test` with no Next.js, no Horizon and no keys — and the reason this
 * logic is worth separating at all, since every branch below is a branch that
 * only ever fires on a bad day and so can never be exercised by hand.
 *
 * ── the distinction the whole file turns on ────────────────────────────────
 *
 * A failed submission is one of two completely different things:
 *
 *   refused   The ledger or Horizon rejected it and it did not apply. There is
 *             a result code saying so. Retrying is safe, and for two codes it
 *             is the right answer: `tx_bad_seq` (someone else used our
 *             sequence number) and `tx_insufficient_fee` (surge pricing moved
 *             above our cap).
 *
 *   unknown   Horizon forwarded it and then stopped talking: a 504, a dropped
 *             connection, a client-side timeout. The transaction may be in a
 *             ledger already.
 *
 * Telling a sender "nothing was moved" in the second case is the one failure
 * this engine must never produce, because it invites them to send again. So an
 * unknown outcome is never rebuilt on a fresh sequence number — rebuilding
 * changes the hash, and a second envelope submitted while the first is still
 * in flight is how you pay twice. It is resolved by looking the original hash
 * up on the ledger instead, which is what `reconcile` means below.
 */

/** What the caller should do about a failed submission. */
export type SubmitVerdict =
  /** Refused outright. Rebuild on a freshly read sequence number and resubmit. */
  | "retry_fresh_sequence"
  /** Refused for fee. Raise the per-operation cap, rebuild, resubmit. */
  | "retry_higher_fee"
  /** Refused before it reached consensus. The same envelope may go again. */
  | "retry_same"
  /** Unknown outcome. Resolve it by hash; never rebuild. */
  | "reconcile"
  /** A real error with a real reason. Report it. */
  | "fatal";

/** The parts of a thrown Horizon/axios error that the verdict depends on. */
export type SubmitFailure = {
  /** HTTP status, when there was a response at all. */
  status?: number;
  /** `extras.result_codes.transaction`, e.g. "tx_bad_seq". */
  transactionCode?: string;
  /** `extras.result_codes.operations`, e.g. ["op_underfunded"]. */
  operationCodes: string[];
  /** Node/axios error code, e.g. "ECONNABORTED" on a client-side timeout. */
  errorCode?: string;
  /** True when the request produced no HTTP response of any kind. */
  noResponse: boolean;
};

type ThrownLike = {
  code?: unknown;
  name?: unknown;
  message?: unknown;
  response?: {
    status?: unknown;
    data?: {
      extras?: {
        result_codes?: { transaction?: unknown; operations?: unknown };
      };
    };
  };
};

function str(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

/**
 * Normalise whatever the SDK threw. The SDK wraps axios, which puts result
 * codes under `response.data.extras` on a rejection and nothing at all there
 * on a timeout, so both shapes have to be read without assuming either.
 */
export function readFailure(err: unknown): SubmitFailure {
  const e = (err ?? {}) as ThrownLike;
  const response = e.response;
  const codes = response?.data?.extras?.result_codes;
  const operations = Array.isArray(codes?.operations)
    ? codes.operations.filter((c): c is string => typeof c === "string")
    : [];

  return {
    status: typeof response?.status === "number" ? response.status : undefined,
    transactionCode: str(codes?.transaction),
    operationCodes: operations,
    errorCode: str(e.code) ?? str(e.name),
    noResponse: response === undefined || response === null,
  };
}

/** Client-side aborts and dead sockets. The request may still have been served. */
const AMBIGUOUS_ERROR_CODES = new Set([
  "ECONNABORTED", // axios' own timeout
  "ETIMEDOUT",
  "ECONNRESET",
  "EPIPE",
  "ERR_CANCELED",
  "AbortError",
  "TimeoutError",
]);

/**
 * Horizon refuses these before the transaction reaches the network, so they
 * carry no risk of a double spend even though they carry no result codes.
 */
const DEFINITE_REFUSALS = new Set([429, 503]);

/**
 * The transaction never applied and the fix is mechanical.
 *
 * `tx_too_late` is in here because it means the envelope's own time bound had
 * already passed when Horizon looked at it: it cannot have run, and rebuilding
 * gives it a fresh `setTimeout` window as well as a fresh sequence number.
 */
const REBUILD_CODES = new Set(["tx_bad_seq", "tx_too_late", "tx_too_early"]);

export function verdictFor(f: SubmitFailure): SubmitVerdict {
  if (f.transactionCode) {
    if (REBUILD_CODES.has(f.transactionCode)) return "retry_fresh_sequence";
    if (f.transactionCode === "tx_insufficient_fee") return "retry_higher_fee";
    // tx_failed, tx_bad_auth, tx_insufficient_balance and friends: a real
    // answer from the ledger. The caller turns it into a sentence.
    return "fatal";
  }

  // An operation-level code with no transaction code should not happen, but if
  // it does the transaction was still judged, so it is not ambiguous.
  if (f.operationCodes.length > 0) return "fatal";

  if (f.status !== undefined && DEFINITE_REFUSALS.has(f.status)) {
    return "retry_same";
  }

  if (f.errorCode && AMBIGUOUS_ERROR_CODES.has(f.errorCode)) return "reconcile";

  // A 5xx with no result codes is Horizon failing to tell us what happened,
  // which is exactly the case that must not be rebuilt.
  if (f.status !== undefined && f.status >= 500) return "reconcile";

  // 4xx with no codes at all: malformed request, bad XDR. Our bug, not a blip.
  if (f.status !== undefined && f.status >= 400) return "fatal";

  // No response, no status, no code we recognise. Could be DNS, could be a
  // socket that died mid-answer. Assume the worse of the two.
  if (f.noResponse) return "reconcile";

  return "fatal";
}

/** Convenience: classify a thrown error in one step. */
export function verdict(err: unknown): SubmitVerdict {
  return verdictFor(readFailure(err));
}

// ── fee escalation ─────────────────────────────────────────────────────────

/**
 * Double the per-operation cap, bounded.
 *
 * The cap is what we authorise, not what we pay: the ledger charges the
 * network minimum unless there is surge pricing, so raising it costs nothing
 * on a quiet network and is the only way through a busy one.
 */
export function nextFee(feePerOp: string | number, capStroops: number): string {
  const current = Math.floor(Number(feePerOp));
  if (!Number.isFinite(current) || current <= 0) return String(capStroops);
  return String(Math.min(capStroops, Math.max(current + 1, current * 2)));
}

// ── backoff ────────────────────────────────────────────────────────────────

const BASE_DELAY_MS = 250;
const MAX_DELAY_MS = 2_000;

/**
 * Exponential with ±25% jitter, so that two requests which collided on the
 * same sequence number do not collide again on the retry.
 *
 * `random` is injectable only so the test can pin it; nothing else passes it.
 */
export function backoffMs(attempt: number, random: () => number = Math.random): number {
  const flat = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** Math.max(0, attempt));
  const jitter = 1 + (random() - 0.5) / 2; // 0.75 … 1.25
  return Math.round(flat * jitter);
}
