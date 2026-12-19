import assert from "node:assert/strict";
import { test } from "node:test";

import { codeMatches, codeOf, looksLikeBalanceId, looksLikeCode } from "./shortid.ts";

const ID = "00000000" + "a".repeat(8) + "b".repeat(56);

test("the code is the eight characters after the type prefix", () => {
  assert.equal(codeOf(ID), "aaaaaaaa");
  assert.equal(codeOf(ID.toUpperCase()), "aaaaaaaa");
  assert.equal(codeOf(ID).length, 8);
});

test("the prefix is skipped because every claim shares it", () => {
  const other = "00000000" + "c".repeat(8) + "d".repeat(56);
  assert.notEqual(codeOf(ID), codeOf(other));
});

test("a code matches its own id and nothing else", () => {
  assert.ok(codeMatches("aaaaaaaa", ID));
  assert.ok(codeMatches("AAAAAAAA", ID));
  assert.ok(!codeMatches("aaaaaaab", ID));
});

test("the two shapes a URL can carry are told apart", () => {
  assert.ok(looksLikeBalanceId(ID));
  assert.ok(!looksLikeBalanceId("aaaaaaaa"));
  assert.ok(looksLikeCode("aaaaaaaa"));
  assert.ok(!looksLikeCode(ID));
  assert.ok(!looksLikeCode("zzzzzzzz"));
  assert.ok(!looksLikeCode("aaaaaaa"));
});
