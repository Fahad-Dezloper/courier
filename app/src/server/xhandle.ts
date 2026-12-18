import "server-only";

import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import { Keypair } from "@stellar/stellar-sdk";

import { ConfigError, X_KEY_SECRET } from "./config.ts";

/**
 * Sending to an X handle, and nothing about it stored anywhere.
 *
 * ── the whole design in one paragraph ──────────────────────────────────────
 * A claim for @alice is a claimable balance whose claimant is a Stellar key
 * derived from the server's root secret and the handle itself:
 *
 *     seed    = HKDF-SHA256(ikm = X_KEY_SECRET, salt = "courier/x-handle/v1",
 *                           info = "x:" + handle, length = 32)
 *     keypair = Keypair.fromRawEd25519Seed(seed)
 *
 * Deriving rather than storing is what lets this feature exist without a
 * database. There is no row that says "balance 0000…f0 belongs to @alice", no
 * table of pending handles to leak, and nothing to keep in step with the
 * ledger. @alice's key is a pure function of her handle, so it can be computed
 * the moment she proves the handle is hers and never written down in between.
 *
 * Two consequences follow, and both are load-bearing.
 *
 * **The derived key is a courier, not a wallet.** Because it depends on the
 * handle alone, every send to @alice is addressed to the same key — so if the
 * money were left sitting in that account, anyone who ever held @alice could
 * come back and take it, today's owner or tomorrow's. It is therefore never
 * left there: `claimToOwnKey` in stellar.ts claims into the derived account
 * and, in the same transaction, moves the whole balance into a fresh account
 * the recipient alone holds and merges the derived one away. The derived key
 * exists for the width of one transaction.
 *
 * **Whoever holds X_KEY_SECRET can claim any outstanding handle send.** That
 * is the same trust the relayer secret already carries, and it is the price of
 * having no database. It is also bounded: the money is only reachable between
 * the send and the claim, and the sweep returns anything unclaimed when the
 * deadline passes.
 *
 * ── what the memo is and is not ───────────────────────────────────────────
 * The creating transaction carries a text memo, `x|alice`, so the claim screen
 * can say whose money it is without being told. The memo is *display only*. A
 * forged memo proves nothing and grants nothing: a claim is authorised by
 * deriving the key from the handle the signed-in user actually proved they own
 * and finding that key in the balance's claimant list. The ledger decides; the
 * memo merely labels.
 */

/** X allows 1-15 characters of [A-Za-z0-9_]. Handles are compared lowercased
 *  because X treats them that way and a derivation cannot guess at case. */
const HANDLE_RE = /^[a-z0-9_]{1,15}$/;

const MEMO_PREFIX = "x|";

/** 28 bytes is the whole of a Stellar text memo. `x|` + 15 is 17; the check
 *  exists so a future prefix change cannot silently produce an invalid
 *  transaction at send time, which is the worst possible moment for it. */
const MEMO_MAX_BYTES = 28;

const HKDF_SALT = "courier/x-handle/v1";
const SEED_BYTES = 32;

/**
 * Accept what a person would actually type and return the one spelling this
 * module works in, or null if it is not a handle at all.
 *
 * Takes `@alice`, `alice`, ` Alice `, and a pasted `https://x.com/alice`,
 * because all four are what ends up in a paste buffer.
 */
export function normaliseHandle(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let s = raw.trim();
  if (s === "") return null;

  // a pasted profile URL: take the first path segment
  const url = s.match(/^https?:\/\/(?:www\.)?(?:x|twitter)\.com\/([^/?#]+)/i);
  if (url) s = url[1];

  s = s.replace(/^@+/, "").trim().toLowerCase();
  return HANDLE_RE.test(s) ? s : null;
}

/** Equal as X would consider them equal. Constant-time, because this is the
 *  comparison that decides whether somebody else's money is handed over. */
export function sameHandle(a: string, b: string): boolean {
  const left = Buffer.from(a.toLowerCase(), "utf8");
  const right = Buffer.from(b.toLowerCase(), "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

/** The text memo that labels a handle send on the ledger. */
export function handleMemo(handle: string): string {
  const memo = `${MEMO_PREFIX}${handle}`;
  if (Buffer.byteLength(memo, "utf8") > MEMO_MAX_BYTES) {
    throw new ConfigError(`memo too long for a Stellar text memo: ${memo}`);
  }
  return memo;
}

/**
 * Read a handle back off a memo, or null for every other memo in the world.
 *
 * Deliberately strict and deliberately powerless: this is what the claim
 * screen prints, not what authorises a claim.
 */
export function handleFromMemo(memo: unknown): string | null {
  if (typeof memo !== "string") return null;
  if (!memo.startsWith(MEMO_PREFIX)) return null;
  return normaliseHandle(memo.slice(MEMO_PREFIX.length));
}

/**
 * The Stellar key a send to this handle is addressed to.
 *
 * Throws rather than falling back to anything when the root secret is unset: a
 * default here would mean every deployment that forgot to set one derived the
 * same keys, which is a shared wallet nobody agreed to.
 */
export function deriveHandleKeypair(handle: string): Keypair {
  const normalised = normaliseHandle(handle);
  if (!normalised) throw new ConfigError(`not an X handle: ${String(handle)}`);

  const secret = X_KEY_SECRET();
  if (secret === "") {
    throw new ConfigError("COURIER_X_KEY_SECRET is not set");
  }

  const seed = hkdfSync(
    "sha256",
    Buffer.from(secret, "utf8"),
    Buffer.from(HKDF_SALT, "utf8"),
    Buffer.from(`x:${normalised}`, "utf8"),
    SEED_BYTES,
  );
  return Keypair.fromRawEd25519Seed(Buffer.from(seed));
}

/**
 * A stable, non-reversible label for one handle, for rate-limit keys and logs.
 *
 * Logging the handle itself would put "who is collecting money, and when" into
 * a log line; this keeps the counter working without keeping the name.
 */
export function handleTag(handle: string): string {
  const secret = X_KEY_SECRET();
  return createHmac("sha256", secret === "" ? HKDF_SALT : secret)
    .update(`tag:${handle.toLowerCase()}`)
    .digest("base64url")
    .slice(0, 16);
}
