import "server-only";

import { createHash, randomInt, scryptSync, timingSafeEqual } from "node:crypto";
import { Keypair } from "@stellar/stellar-sdk";

import { WORDS, WORD_BITS } from "./wordlist";

/**
 * ───────────────────────────────────────────────────────────────────────────
 * THE SPLIT KEY
 * ───────────────────────────────────────────────────────────────────────────
 *
 * A Stellar claimable balance is addressed to an ed25519 public key, and only
 * the holder of the matching secret can claim it. The product, however, hands
 * a stranger two human-sized things: a URL and a four-word passphrase. This
 * module is the bridge, and it is built so that **either half alone is
 * useless**.
 *
 *   link half        32 random bytes, base64url, carried in the URL *fragment*
 *                    (`/claim/<balanceId>#k=<linkKey>`). A fragment is never
 *                    sent to a server, so it stays out of access logs, proxy
 *                    logs and Referer headers.
 *
 *   spoken half      four words drawn uniformly from a 512-word list
 *                    (wordlist.ts) = 36 bits. Sent separately: a different
 *                    message, a phone call, a sticky note.
 *
 * Derivation, in full:
 *
 *   salt  = SHA-256( "courier/claim-key/v1" || rawBytes(linkKey) )
 *   seed  = scrypt( password = normalise(passphrase),
 *                   salt     = salt,
 *                   dkLen    = 32,
 *                   N = 2^16, r = 8, p = 1 )          // 64 MiB, ~0.3-0.8 s
 *   keypair = Keypair.fromRawEd25519Seed(seed)
 *
 * The link half is the scrypt **salt**, not part of the password, which is the
 * standard "secret salt / pepper" construction. Two consequences, both
 * intended:
 *
 *   - Passphrase leaked, link not. The attacker has the password but no salt,
 *     and the salt is 256 bits of randomness. There is nothing to brute force.
 *     They also do not know which balance id to aim at.
 *
 *   - Link leaked, passphrase not. The attacker can read the recipient public
 *     key straight off the ledger (it is a public claimant on the balance), so
 *     they can verify guesses offline, with no help from this server. Their
 *     work is 512^4 = 6.9e10 scrypt evaluations, each 64 MiB and a few hundred
 *     milliseconds. Memory-hardness blunts GPUs, and a claim is only open for
 *     hours or days before the sender can reclaim it. This is the weaker of
 *     the two directions, and it is the reason the wordlist is 512 long rather
 *     than the ten-word toy list the UI mock shipped with.
 *
 * Nothing derived here is ever stored. The recipient secret exists for the few
 * hundred milliseconds it takes to sign one transaction, and after the claim
 * it controls an account holding whatever was claimed — which is the point.
 *
 * Changing any constant below invalidates every outstanding claim link, since
 * the derived account would no longer match the on-chain claimant. Hence the
 * "/v1" in the domain-separation string.
 */

const DOMAIN = "courier/claim-key/v1";

/** 2^16 * 8 * 128 = 64 MiB. maxmem must sit above that or Node throws. */
const SCRYPT = {
  N: 1 << 16,
  r: 8,
  p: 1,
  maxmem: 192 * 1024 * 1024,
} as const;

const SEED_BYTES = 32;
const LINK_KEY_BYTES = 32;
const PASSPHRASE_WORDS = 4;

/** Entropy of a generated passphrase, for the record: 4 * 9 = 36 bits. */
export const PASSPHRASE_BITS = PASSPHRASE_WORDS * WORD_BITS;

// ── the two halves ─────────────────────────────────────────────────────────

/** The link half: 32 bytes of CSPRNG, base64url, 43 characters, no padding. */
export function makeLinkKey(): string {
  return Buffer.from(
    globalThis.crypto.getRandomValues(new Uint8Array(LINK_KEY_BYTES)),
  ).toString("base64url");
}

/**
 * The spoken half. `randomInt` is rejection-sampled by Node, so the draw is
 * uniform; `Math.random()` here would quietly cost bits.
 */
export function makePassphrase(): string {
  const picked: string[] = [];
  for (let i = 0; i < PASSPHRASE_WORDS; i += 1) {
    picked.push(WORDS[randomInt(WORDS.length)]);
  }
  return picked.join("-");
}

/**
 * Typing tolerance. Case, surrounding space, and whatever separator the
 * recipient reaches for (space, underscore, comma, several hyphens) all
 * collapse to the canonical `word-word-word-word`. Anything that is not a
 * letter or a digit is a separator.
 *
 * This runs on both sides of the derivation, so it must stay stable: loosening
 * it later is safe, tightening it would break live links.
 */
export function normalisePassphrase(input: string): string {
  return input
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

// ── derivation ─────────────────────────────────────────────────────────────

function saltFor(linkKey: string): Buffer {
  const raw = Buffer.from(linkKey, "base64url");
  if (raw.length !== LINK_KEY_BYTES) {
    // A truncated fragment (chat apps love eating the tail of a URL) must not
    // silently derive a different, valid-looking account.
    throw new BadLinkKeyError(
      `link key must decode to ${LINK_KEY_BYTES} bytes, got ${raw.length}`,
    );
  }
  return createHash("sha256").update(DOMAIN).update(raw).digest();
}

export class BadLinkKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BadLinkKeyError";
  }
}

/**
 * The whole point of this file. Both halves in, one Stellar keypair out.
 *
 * Deliberately synchronous: scrypt's async form would let a burst of claim
 * requests run several 64 MiB allocations concurrently. Serialising them on the
 * event loop is the cheaper failure mode for a route handler.
 */
export function deriveRecipientKeypair(
  linkKey: string,
  passphrase: string,
): Keypair {
  const salt = saltFor(linkKey);
  const seed = scryptSync(
    normalisePassphrase(passphrase),
    salt,
    SEED_BYTES,
    SCRYPT,
  );
  return Keypair.fromRawEd25519Seed(seed);
}

/** Constant-time compare, used when checking a derived key against a claimant. */
export function sameKey(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}
