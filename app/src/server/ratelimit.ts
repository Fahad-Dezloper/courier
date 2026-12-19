import "server-only";

/**
 * ───────────────────────────────────────────────────────────────────────────
 * RATE LIMITING
 * ───────────────────────────────────────────────────────────────────────────
 *
 * The send endpoint has no authentication in front of it. It no longer spends
 * a float — the money is the sender's own, out of their own wallet — but it
 * does ask the relayer to sponsor a reserve for every claim opened and to pay
 * a fee for every one collected, and an uncapped endpoint that commits the
 * operator's reserves is drained the same way an uncapped faucet was.
 *
 * Two caps now, strongest last:
 *
 *   1. per IP, rolling window        stops one person looping a script
 *   2. the float floor in config.ts  the only cap that cannot be evaded
 *
 * Honest limitation, stated here rather than buried in a README: this store is
 * a `Map` in the module scope. On Vercel that is per serverless instance and
 * dies with it, so a determined caller spread across many cold starts gets
 * more than `limit`. It is a speed bump, not a gate. Cap (2) is the real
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

  // Which slot is mine: the one just pushed. Releasing used to search by
  // timestamp value, so two reservations landing in the same millisecond —
  // ordinary under load, which is exactly when this matters — had one release
  // give back the other's slot.
  let released = false;
  return {
    ok: true,
    retryAfterMs: 0,
    release() {
      if (released) return;
      released = true;
      const current = buckets.get(key) ?? [];
      const at = current.lastIndexOf(now);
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
    if (first) return normaliseIp(first);
  }
  const direct =
    req.headers.get("x-real-ip") ?? req.headers.get("cf-connecting-ip");
  return direct ? normaliseIp(direct) : "unknown";
}

/**
 * Collapse an address to the smallest unit a person plausibly controls.
 *
 * IPv4 is one address per key. IPv6 is not: a single residential connection is
 * handed a /64, which is 18 quintillion addresses, so keying on the full
 * address lets anyone on an ordinary home line take an unlimited number of
 * slots one request at a time. This is not a header-forgery problem — it is
 * true even where the proxy is honest. Key on the /64 instead, which is the
 * subscriber, not the socket.
 */
function normaliseIp(raw: string): string {
  const ip = raw.replace(/^\[|\]$/g, "").split("%")[0] ?? raw;
  if (!ip.includes(":")) return ip;

  // Expand :: so the first four groups can be read positionally.
  const [head = "", tail = ""] = ip.split("::", 2);
  const headGroups = head ? head.split(":") : [];
  const tailGroups = tail ? tail.split(":") : [];
  const fill = ip.includes("::")
    ? Array(Math.max(0, 8 - headGroups.length - tailGroups.length)).fill("0")
    : [];
  const groups = [...headGroups, ...fill, ...tailGroups];
  if (groups.length < 4) return ip;

  return groups
    .slice(0, 4)
    .map((g) => (g === "" ? "0" : g.toLowerCase().replace(/^0+(?=.)/, "")))
    .join(":") + "::/64";
}

export function humanWait(ms: number): string {
  const mins = Math.ceil(ms / 60_000);
  if (mins < 60) return `${mins} minute${mins === 1 ? "" : "s"}`;
  const hrs = Math.ceil(mins / 60);
  return `${hrs} hour${hrs === 1 ? "" : "s"}`;
}
