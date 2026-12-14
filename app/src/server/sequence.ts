/**
 * ───────────────────────────────────────────────────────────────────────────
 * ONE TRANSACTION AT A TIME, PER ACCOUNT
 * ───────────────────────────────────────────────────────────────────────────
 *
 * A Stellar transaction carries the source account's next sequence number, and
 * the ledger accepts exactly one transaction per account per ledger. Courier
 * has two accounts and no per-user accounts, so every claim ever created
 * shares one sender and every redemption shares one relayer. Two requests that
 * arrive in the same few seconds read the same sequence number, build the same
 * sequence number into two different envelopes, and one of them is refused
 * with `tx_bad_seq`.
 *
 * This is not a rare case. It is the main case: the product's own pitch is a
 * QR code on a slide, and a room scanning it at once is a burst of concurrent
 * requests against a single sender account. Measured before this file existed,
 * four simultaneous sends produced **one** success and three failures, after
 * 36 seconds of retrying — retrying cannot fix it, because every retry reloads
 * the same sequence number the others are reloading.
 *
 * So submissions queue per account instead. The queue is a promise chain: each
 * caller waits for the previous holder to finish before reading a sequence
 * number, which makes the read-build-submit sequence atomic with respect to
 * the other requests this instance is serving.
 *
 * ── what this does and does not buy ────────────────────────────────────────
 *
 * It is correct and it is bounded, and it costs latency: each turn waits for
 * its predecessor's transaction to be included, roughly one ledger, so the
 * tenth person in a burst waits for nine ledgers. A caller that would wait
 * longer than its budget is told Courier is busy rather than being queued
 * indefinitely — a clear 503 beats a request that dies in the function's
 * execution limit.
 *
 * Like `ratelimit.ts`, the state is module scope, so on a serverless platform
 * it is per instance: two instances can still collide, and the retry loop in
 * stellar.ts is what catches that. Between them the two cover the realistic
 * cases; what would remove the ceiling altogether is channel accounts — a pool
 * of source accounts that only supply sequence numbers, with the operations
 * still sourced from the funded account — and that is the next thing to build
 * here, not a bigger timeout.
 *
 * Deliberately free of imports so `sequence.test.ts` can run it under Node's
 * own test runner. It signals a timeout by returning `null` rather than
 * throwing, which keeps the error vocabulary in the caller where it belongs.
 */

export type Lease = {
  /** True when this caller had to wait for another one. The caller uses it to
   *  decide whether an account it loaded earlier is still fresh. */
  contended: boolean;
  /** How long the wait was, in ms. For the log line. */
  waitedMs: number;
  /** Hands the turn to the next caller. Must be called exactly once, in a
   *  `finally`, or every later request for this account waits forever. */
  release: () => void;
};

/** Tail of the queue per account. Bounded by the number of Courier accounts
 *  (two), so it is never swept. */
const tails = new Map<string, Promise<void>>();

/** Queue depth per account, so a caller can be refused before it joins a queue
 *  it has no hope of reaching the front of. */
const waiting = new Map<string, number>();

export function queueDepth(key: string): number {
  return waiting.get(key) ?? 0;
}

/**
 * Join the queue for `key`, synchronously.
 *
 * Returns the promise to wait on (the previous holder's turn ending) and the
 * function that leaves again. Both `acquire` and `tryAcquire` go through this,
 * because the join has to be one unbroken run of synchronous statements: an
 * `await` between reading the tail and setting it would let two callers chain
 * off the same predecessor and then hold the turn together.
 */
function join(key: string): { previous: Promise<void>; leave: () => void } {
  const previous = tails.get(key) ?? Promise.resolve();

  let release!: () => void;
  const mine = new Promise<void>((resolve) => {
    release = resolve;
  });

  tails.set(
    key,
    previous.then(
      () => mine,
      () => mine,
    ),
  );
  waiting.set(key, queueDepth(key) + 1);

  let left = false;
  return {
    previous,
    /** Leaves the queue. Called exactly once, on whichever path is taken. */
    leave() {
      if (left) return;
      left = true;
      waiting.set(key, Math.max(0, queueDepth(key) - 1));
      release();
    },
  };
}

/**
 * Take the turn for `key` only if it is free this instant.
 *
 * This is how the channel pool finds an idle account without waiting on a busy
 * one first: a depth of zero means nobody holds the turn and nobody is queued
 * for it, so the tail is already resolved and the turn is ours with nothing to
 * await. Synchronous on purpose — the moment this yields, another caller can
 * run and the answer stops being true.
 */
export function tryAcquire(key: string): Lease | null {
  if (queueDepth(key) > 0) return null;
  const { leave } = join(key);
  return { contended: false, waitedMs: 0, release: leave };
}

/**
 * Take the turn for `key`, waiting at most `waitMs` for it.
 *
 * Returns `null` if the turn did not come in time, in which case nothing was
 * reserved and there is nothing to release.
 */
export async function acquire(key: string, waitMs: number): Promise<Lease | null> {
  // Chain first, so that a caller arriving while we wait queues behind us
  // rather than racing us for the same sequence number.
  const { previous, leave } = join(key);

  const startedAt = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const got = await Promise.race([
    previous.then(
      () => true,
      () => true,
    ),
    new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), waitMs);
    }),
  ]);
  if (timer) clearTimeout(timer);

  const waitedMs = Date.now() - startedAt;

  if (!got) {
    // Give the turn straight back. `mine` is already in the chain, so
    // resolving it keeps the queue moving instead of wedging it.
    leave();
    return null;
  }

  return { contended: waitedMs > 1, waitedMs, release: leave };
}

/** Test seam. Never called by the app. */
export function resetQueues(): void {
  tails.clear();
  waiting.clear();
}
