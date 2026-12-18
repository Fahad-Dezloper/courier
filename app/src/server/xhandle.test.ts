/**
 * Unit tests for handle binding and the key a handle derives.
 *
 *   npm test
 *
 * No network. Everything here is pure: what counts as a handle, what the memo
 * says, and which Stellar key a handle maps to. The parts that talk to Horizon
 * are covered by `npm run e2e`.
 *
 * The properties pinned here are the ones the feature's safety rests on. If
 * `@Alice` and `alice` ever derived different keys, money sent to one spelling
 * would be unreachable by the person who proved the other.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

process.env.COURIER_X_KEY_SECRET ??= "0".repeat(64);

const { normaliseHandle, sameHandle, handleMemo, handleFromMemo, deriveHandleKeypair, handleTag } =
  await import("./xhandle.ts");

test("a handle is accepted however a person types it", () => {
  for (const given of ["alice", "@alice", " @Alice ", "ALICE", "https://x.com/alice", "https://twitter.com/Alice?s=20"]) {
    assert.equal(normaliseHandle(given), "alice", `rejected: ${given}`);
  }
});

test("underscores and digits are handles; spaces and dots are not", () => {
  assert.equal(normaliseHandle("a_1"), "a_1");
  assert.equal(normaliseHandle("___"), "___");
  assert.equal(normaliseHandle("ali ce"), null);
  assert.equal(normaliseHandle("ali.ce"), null);
  assert.equal(normaliseHandle("ali-ce"), null);
});

test("fifteen characters is a handle, sixteen is not", () => {
  assert.equal(normaliseHandle("a".repeat(15)), "a".repeat(15));
  assert.equal(normaliseHandle("a".repeat(16)), null);
});

test("an empty handle, and anything that is not a string, is not a handle", () => {
  for (const given of ["", "   ", "@", null, undefined, 7, {}, []]) {
    assert.equal(normaliseHandle(given), null, `accepted: ${JSON.stringify(given)}`);
  }
});

test("handles compare case-insensitively and by nothing else", () => {
  assert.ok(sameHandle("alice", "ALICE"));
  assert.ok(sameHandle("A_l1", "a_L1"));
  assert.ok(!sameHandle("alice", "alicia"));
  // Not a prefix match: a shorter handle must never satisfy a longer one.
  assert.ok(!sameHandle("alice", "alice2"));
});

test("the memo round-trips, and fits a Stellar text memo", () => {
  for (const handle of ["a", "alice", "a".repeat(15)]) {
    const memo = handleMemo(handle);
    assert.ok(Buffer.byteLength(memo, "utf8") <= 28, `memo too long: ${memo}`);
    assert.equal(handleFromMemo(memo), handle);
  }
});

test("a memo that is not ours reads as no handle at all", () => {
  for (const memo of ["", "alice", "x|", "x|ali ce", "x|" + "a".repeat(16), "hello", null, 7]) {
    assert.equal(handleFromMemo(memo), null, `accepted: ${JSON.stringify(memo)}`);
  }
});

test("one handle derives one key, every time", () => {
  const a = deriveHandleKeypair("alice");
  const b = deriveHandleKeypair("alice");
  assert.equal(a.publicKey(), b.publicKey());
  assert.match(a.publicKey(), /^G[A-Z2-7]{55}$/);
});

test("the spelling of the handle does not change the key", () => {
  const plain = deriveHandleKeypair("alice").publicKey();
  assert.equal(deriveHandleKeypair("@Alice").publicKey(), plain);
  assert.equal(deriveHandleKeypair(" ALICE ").publicKey(), plain);
  assert.equal(deriveHandleKeypair("https://x.com/alice").publicKey(), plain);
});

test("different handles derive different keys", () => {
  const seen = new Set<string>();
  for (const handle of ["alice", "alicia", "alice1", "bob", "_alice"]) {
    const key = deriveHandleKeypair(handle).publicKey();
    assert.ok(!seen.has(key), `collision on ${handle}`);
    seen.add(key);
  }
});

test("a different root secret derives a different key for the same handle", () => {
  const before = deriveHandleKeypair("alice").publicKey();
  const original = process.env.COURIER_X_KEY_SECRET;
  process.env.COURIER_X_KEY_SECRET = "1".repeat(64);
  try {
    assert.notEqual(deriveHandleKeypair("alice").publicKey(), before);
  } finally {
    process.env.COURIER_X_KEY_SECRET = original;
  }
});

test("no root secret derives nothing, rather than deriving a shared default", () => {
  const original = process.env.COURIER_X_KEY_SECRET;
  process.env.COURIER_X_KEY_SECRET = "";
  try {
    assert.throws(() => deriveHandleKeypair("alice"), /COURIER_X_KEY_SECRET/);
  } finally {
    process.env.COURIER_X_KEY_SECRET = original;
  }
});

test("something that is not a handle derives nothing", () => {
  assert.throws(() => deriveHandleKeypair("ali ce"), /not an X handle/);
  assert.throws(() => deriveHandleKeypair("a".repeat(16)), /not an X handle/);
});

test("the log tag is stable, case-insensitive, and not the handle", () => {
  const tag = handleTag("alice");
  assert.equal(tag, handleTag("ALICE"));
  assert.notEqual(tag, handleTag("bob"));
  assert.ok(!tag.includes("alice"));
  assert.equal(tag.length, 16);
});
