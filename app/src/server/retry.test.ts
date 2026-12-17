/**
 * Unit tests for the submission policy.
 *
 *   npm test
 *
 * Run by Node's own test runner with type stripping, so there is no test
 * framework, no transform step and no config file. That is only possible
 * because `retry.ts` imports nothing — see the note at the top of it.
 *
 * What is being pinned here is one rule: a failure whose result codes prove
 * the transaction did not apply may be rebuilt, and a failure that proves
 * nothing may not. Getting that backwards is how a payment engine pays twice,
 * and it is not a case that can be reached by clicking around.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { backoffMs, nextFee, readFailure, verdict, verdictFor } from "./retry.ts";

/** The shape the SDK throws: an axios rejection with Horizon's body on it. */
function horizonError(
  status: number,
  result_codes?: { transaction?: string; operations?: string[] },
) {
  return { response: { status, data: { extras: { result_codes } } } };
}

test("reads result codes out of an axios-shaped rejection", () => {
  const f = readFailure(
    horizonError(400, { transaction: "tx_failed", operations: ["op_underfunded"] }),
  );
  assert.equal(f.status, 400);
  assert.equal(f.transactionCode, "tx_failed");
  assert.deepEqual(f.operationCodes, ["op_underfunded"]);
  assert.equal(f.noResponse, false);
});

test("survives a rejection with no body, no codes and no response", () => {
  const f = readFailure(new Error("socket hang up"));
  assert.equal(f.status, undefined);
  assert.equal(f.transactionCode, undefined);
  assert.deepEqual(f.operationCodes, []);
  assert.equal(f.noResponse, true);
});

test("survives being handed nothing at all", () => {
  assert.equal(readFailure(undefined).noResponse, true);
  assert.equal(readFailure(null).noResponse, true);
  assert.equal(verdict(null), "reconcile");
});

test("a stolen sequence number is rebuilt", () => {
  assert.equal(verdict(horizonError(400, { transaction: "tx_bad_seq" })), "retry_fresh_sequence");
});

test("an expired time bound is rebuilt, because it cannot have applied", () => {
  assert.equal(verdict(horizonError(400, { transaction: "tx_too_late" })), "retry_fresh_sequence");
});

test("surge pricing raises the fee cap rather than giving up", () => {
  assert.equal(
    verdict(horizonError(400, { transaction: "tx_insufficient_fee" })),
    "retry_higher_fee",
  );
});

test("a judged failure is reported, not retried", () => {
  for (const transaction of ["tx_failed", "tx_bad_auth", "tx_insufficient_balance"]) {
    assert.equal(verdict(horizonError(400, { transaction })), "fatal", transaction);
  }
});

test("an operation code with no transaction code still counts as judged", () => {
  assert.equal(verdict(horizonError(400, { operations: ["op_no_trust"] })), "fatal");
});

test("Horizon's own rate limit and unavailability are refusals, so the same envelope may go again", () => {
  assert.equal(verdict(horizonError(429)), "retry_same");
  assert.equal(verdict(horizonError(503)), "retry_same");
});

test("a 504 with no codes is unknown, never rebuilt", () => {
  // The case that matters: Horizon forwarded the transaction and then timed
  // out waiting for it. Rebuilding here is a double spend.
  assert.equal(verdict(horizonError(504)), "reconcile");
  assert.equal(verdict(horizonError(500)), "reconcile");
  assert.equal(verdict(horizonError(502)), "reconcile");
});

test("a client-side timeout is unknown, never rebuilt", () => {
  for (const code of ["ECONNABORTED", "ETIMEDOUT", "ECONNRESET", "AbortError"]) {
    assert.equal(verdict({ code }), "reconcile", code);
  }
  assert.equal(verdict({ name: "TimeoutError" }), "reconcile");
});

test("a malformed request is our bug, not a blip", () => {
  assert.equal(verdict(horizonError(404)), "fatal");
  assert.equal(verdict(horizonError(422)), "fatal");
});

test("no verdict but fatal lets a caller rebuild", () => {
  // Belt and braces: nothing outside this list may rebuild an envelope.
  const rebuilding: string[] = [];
  for (const f of [
    horizonError(400, { transaction: "tx_bad_seq" }),
    horizonError(400, { transaction: "tx_too_late" }),
    horizonError(400, { transaction: "tx_too_early" }),
    horizonError(400, { transaction: "tx_insufficient_fee" }),
    horizonError(429),
    horizonError(504),
    horizonError(400, { transaction: "tx_failed" }),
    { code: "ECONNABORTED" },
    new Error("socket hang up"),
  ]) {
    const v = verdict(f);
    if (v === "retry_fresh_sequence" || v === "retry_higher_fee") {
      rebuilding.push(readFailure(f).transactionCode ?? "none");
    }
  }
  assert.deepEqual(rebuilding.sort(), [
    "tx_bad_seq",
    "tx_insufficient_fee",
    "tx_too_early",
    "tx_too_late",
  ]);
});

test("verdictFor accepts a hand-built failure", () => {
  assert.equal(
    verdictFor({ operationCodes: [], noResponse: true, errorCode: "ECONNRESET" }),
    "reconcile",
  );
});

// ── fee escalation ─────────────────────────────────────────────────────────

test("the fee cap doubles and then stops", () => {
  assert.equal(nextFee(1000, 20000), "2000");
  assert.equal(nextFee("2000", 20000), "4000");
  assert.equal(nextFee(15000, 20000), "20000");
  assert.equal(nextFee(20000, 20000), "20000");
});

test("a nonsense fee falls back to the cap instead of staying nonsense", () => {
  assert.equal(nextFee("abc", 20000), "20000");
  assert.equal(nextFee(0, 20000), "20000");
  assert.equal(nextFee(-5, 20000), "20000");
});

test("a fee of 1 still moves", () => {
  // current * 2 on a tiny value must not round back to itself.
  assert.equal(nextFee(1, 20000), "2");
});

// ── backoff ────────────────────────────────────────────────────────────────

test("backoff grows and is bounded", () => {
  const mid = () => 0.5; // no jitter
  assert.equal(backoffMs(0, mid), 250);
  assert.equal(backoffMs(1, mid), 500);
  assert.equal(backoffMs(2, mid), 1000);
  assert.equal(backoffMs(9, mid), 2000);
  assert.equal(backoffMs(-1, mid), 250);
});

test("jitter stays inside a quarter either way", () => {
  assert.equal(backoffMs(1, () => 0), 375);
  assert.equal(backoffMs(1, () => 1), 625);
  for (let i = 0; i < 200; i += 1) {
    const ms = backoffMs(2);
    assert.ok(ms >= 750 && ms <= 1250, `${ms} outside 750…1250`);
  }
});
