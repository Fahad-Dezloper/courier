import "server-only";

/**
 * ───────────────────────────────────────────────────────────────────────────
 * RATE LIMITING
 * ───────────────────────────────────────────────────────────────────────────
 *
 * /api/faucet and /api/claims both spend XLM out of a funded account with no
 * authentication in front of them. An uncapped endpoint like that is drained
 * within hours, testnet or not, because draining it is free sport.
 *
 * Three independent caps, strongest last:
 *
 *   1. per IP, rolling window        stops one person looping a script
 *   2. global, rolling 24 hours      bounds the daily burn
 *   3. the float floor in config.ts  the only cap that cannot be evaded
 *
 * Honest limitation, stated here rather than buried in a README: this store is
 * a `Map` in the module scope. On Vercel that is per serverless instance and
 * dies with it, so a determined caller spread across many cold starts gets
 * more than `limit`. It is a speed bump, not a gate. Cap (3) is the real
 * gate, and for anything beyond a demo this wants a shared store —
 * Vercel KV or Upstash Redis — behind the same `reserve()` signature. The
 * signature is the whole point of this file being separate.
 *
 * Buckets are reserved before the Stellar transaction and released if it
 * fails, so a caller is never charged a slot for a claim that did not happen.
 */

type Bucket = number[];

const buckets = new Map<string, Bucket>();

/** Keeps the Map from growing without bound on a long-lived instance. */
let lastSweep = 0;
const SWEEP_EVERY_MS = 60_000;
const MAX_WINDOW_MS = 24 * 3_600_000;

function sweep(now: number): void {
  if (now - lastSweep < SWEEP_EVERY_MS) return;
  lastSweep = now;
  for (const [key, stamps] of buckets) {
    const kept = stamps.filter((t) => now - t < MAX_WINDOW_MS);
    if (kept.length === 0) buckets.delete(key);
    else buckets.set(key, kept);
  }
}

export type Reservation = {
  ok: boolean;
  /** Milliseconds until the oldest hit in the window falls out. */
  retryAfterMs: number;
  /** Hands the slot back. Call on failure; never call twice. */
  release: () => void;
};

const noop = () => {};

/**
 * Take one slot from `key` if the window allows it.
 *
 * Deliberately not an async/await signature even though a Redis-backed version
 * would need one — see the note above; when that day comes this returns a
 * Promise and the four call sites grow an `await`.
 */
export function reserve(key: string, limit: number, windowMs: number): Reservation {
  const now = Date.now();
  sweep(now);

  const stamps = (buckets.get(key) ?? []).filter((t) => now - t < windowMs);

  if (stamps.length >= limit) {
    buckets.set(key, stamps);
    const oldest = Math.min(...stamps);
    return {
      ok: false,
      retryAfterMs: Math.max(1000, windowMs - (now - oldest)),
      release: noop,
    };
  }

  stamps.push(now);
  buckets.set(key, stamps);

  let released = false;
  return {
    ok: true,
    retryAfterMs: 0,
    release() {
      if (released) return;
      released = true;
      const current = buckets.get(key) ?? [];
      const at = current.indexOf(now);
      if (at !== -1) {
        current.splice(at, 1);
        buckets.set(key, current);
      }
    },
  };
}

/** How many slots `key` has used inside `windowMs`. Read-only; for diagnostics. */
export function used(key: string, windowMs: number): number {
  const now = Date.now();
  return (buckets.get(key) ?? []).filter((t) => now - t < windowMs).length;
}

/**
 * The caller's address.
 *
 * `x-forwarded-for` is only trustworthy behind a proxy that overwrites it,
 * which Vercel does. Running this app on bare Node behind nothing would let a
 * caller forge the header and walk straight past cap (1) — cap (3) still
 * holds.
 */
export function clientIp(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) {
    const first = fwd.split(",")[0]?.trim();
    if (first) return first;
  }
  return (
    req.headers.get("x-real-ip") ??
    req.headers.get("cf-connecting-ip") ??
    "unknown"
  );
}

export function humanWait(ms: number): string {
  const mins = Math.ceil(ms / 60_000);
  if (mins < 60) return `${mins} minute${mins === 1 ? "" : "s"}`;
  const hrs = Math.ceil(mins / 60);
  return `${hrs} hour${hrs === 1 ? "" : "s"}`;
}
