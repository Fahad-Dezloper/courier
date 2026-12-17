/**
 * Unit tests for the rate limiter's addressing and slot accounting.
 *
 *   npm test
 *
 * Both of the things pinned here are security-relevant and neither is
 * reachable by hand: an address collapsed too far blocks a whole city, one
 * collapsed too little is no limit at all, and a slot released by the wrong
 * caller only goes wrong when two requests land in the same millisecond, which
 * is precisely when the limit is doing work.
 */

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { clientIp, humanWait, reserve, used } from "./ratelimit.ts";

/** A request carrying one forwarded-for value, as Vercel presents it. */
function from(ip: string): Request {
  return new Request("https://courier.cash/api/claims", {
    headers: { "x-forwarded-for": ip },
  });
}

let counter = 0;
beforeEach(() => {
  counter += 1;
});
/** A fresh bucket key per test: the store is module scope by design. */
const key = (name: string) => `test:${name}:${counter}`;

// ── addressing ─────────────────────────────────────────────────────────────

test("an IPv4 address is one key, unchanged", () => {
  assert.equal(clientIp(from("203.0.113.7")), "203.0.113.7");
});

test("only the leftmost forwarded value is taken", () => {
  assert.equal(clientIp(from("203.0.113.7, 70.41.3.18, 150.172.238.178")), "203.0.113.7");
});

test("an IPv6 address collapses to its /64, so one home line is one key", () => {
  // Same subscriber, different addresses in the same /64: must collide.
  const a = clientIp(from("2001:db8:85a3:1111:0000:0000:0000:0001"));
  const b = clientIp(from("2001:db8:85a3:1111:ffff:ffff:ffff:ffff"));
  assert.equal(a, b, "the same /64 must produce the same key");
  assert.match(a, /\/64$/);
});

test("different /64s stay different keys", () => {
  const a = clientIp(from("2001:db8:85a3:1111::1"));
  const b = clientIp(from("2001:db8:85a3:2222::1"));
  assert.notEqual(a, b, "a /64 is the unit, not the whole /48");
});

test("a compressed address expands before it is cut", () => {
  // 2001:db8::1 is 2001:0db8:0000:0000:...  so its /64 is 2001:db8:0:0.
  assert.equal(clientIp(from("2001:db8::1")), clientIp(from("2001:db8:0:0:dead:beef:1:2")));
});

test("leading zeroes and case do not make a second key", () => {
  assert.equal(
    clientIp(from("2001:0DB8:85A3:0001::9")),
    clientIp(from("2001:db8:85a3:1::abcd")),
  );
});

test("a bracketed address with a zone is handled", () => {
  assert.equal(clientIp(from("[2001:db8:85a3:1111::1]")), clientIp(from("2001:db8:85a3:1111::2")));
});

test("loopback and a bare short address do not throw", () => {
  assert.equal(typeof clientIp(from("::1")), "string");
  assert.equal(typeof clientIp(from("fe80::1")), "string");
});

test("no usable header is 'unknown' rather than an empty key", () => {
  const bare = new Request("https://courier.cash/api/claims");
  assert.equal(clientIp(bare), "unknown");
});

test("x-real-ip is used when forwarded-for is absent, and normalised too", () => {
  const r = new Request("https://courier.cash/api/claims", {
    headers: { "x-real-ip": "2001:db8:85a3:1111::5" },
  });
  assert.match(clientIp(r), /\/64$/);
});

// ── slot accounting ────────────────────────────────────────────────────────

test("a reservation inside the limit is granted", () => {
  const k = key("grant");
  const r = reserve(k, 2, 60_000);
  assert.equal(r.ok, true);
  assert.equal(used(k, 60_000), 1);
});

test("the limit refuses the slot past it, and says how long to wait", () => {
  const k = key("refuse");
  assert.equal(reserve(k, 2, 60_000).ok, true);
  assert.equal(reserve(k, 2, 60_000).ok, true);
  const third = reserve(k, 2, 60_000);
  assert.equal(third.ok, false);
  assert.ok(third.retryAfterMs >= 1000, "a refusal carries a wait");
});

test("releasing gives back the caller's own slot, not a neighbour's", () => {
  // Two reservations in the same millisecond is the case that used to break:
  // release() searched by timestamp and removed whichever matched first.
  const k = key("release");
  const first = reserve(k, 5, 60_000);
  const second = reserve(k, 5, 60_000);
  assert.equal(used(k, 60_000), 2);

  first.release();
  assert.equal(used(k, 60_000), 1, "exactly one slot came back");

  second.release();
  assert.equal(used(k, 60_000), 0, "and the other one still could");
});

test("releasing twice does not refund a slot that was never taken", () => {
  const k = key("double");
  const r = reserve(k, 5, 60_000);
  r.release();
  r.release();
  assert.equal(used(k, 60_000), 0);
});

test("releasing a refusal is harmless", () => {
  const k = key("refused-release");
  reserve(k, 1, 60_000);
  const refused = reserve(k, 1, 60_000);
  assert.equal(refused.ok, false);
  refused.release();
  assert.equal(used(k, 60_000), 1, "the holder keeps its slot");
});

test("humanWait reads as a duration a person would say", () => {
  assert.equal(typeof humanWait(1000), "string");
  assert.ok(humanWait(90_000).length > 0);
});
