/**
 * Unit tests for the X sign-in handshake and the session cookie it leaves.
 *
 *   npm test
 *
 * No network: the two calls to X live in `identify`, which `npm run e2e`
 * cannot reach either without X's own servers. What is pinned here is
 * everything that decides whether a browser is allowed to call itself @alice —
 * the PKCE challenge, the signature on the cookie, and its expiry.
 *
 * The session cookie is the only thing standing between a stranger and a
 * recipient's money on the handle path, so each of these is a property that
 * must not regress rather than a line of coverage.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

process.env.COURIER_SESSION_SECRET ??= "test-session-secret";
process.env.X_CLIENT_ID ??= "test-client-id";
process.env.X_CLIENT_SECRET ??= "test-client-secret";
process.env.COURIER_ORIGIN ??= "https://www.courier.cash";

const {
  SESSION_COOKIE,
  authorizeUrl,
  challengeOf,
  clearCookie,
  cookieHeader,
  makeState,
  makeVerifier,
  readCookie,
  readSession,
  sessionOf,
  signSession,
} = await import("./xauth.ts");

const ALICE = { id: "4242", username: "alice" };

function reqWithCookie(value: string): Request {
  return new Request("https://www.courier.cash/api/x/me", {
    headers: { cookie: `${SESSION_COOKIE}=${value}` },
  });
}

// ── PKCE ───────────────────────────────────────────────────────────────────

test("the challenge is the SHA-256 of the verifier, base64url", () => {
  const verifier = makeVerifier();
  const expected = createHash("sha256").update(verifier).digest("base64url");
  assert.equal(challengeOf(verifier), expected);
});

test("verifiers and states are fresh every time", () => {
  const verifiers = new Set(Array.from({ length: 50 }, () => makeVerifier()));
  const states = new Set(Array.from({ length: 50 }, () => makeState()));
  assert.equal(verifiers.size, 50);
  assert.equal(states.size, 50);
});

test("the verifier is within the PKCE length limits", () => {
  const verifier = makeVerifier();
  assert.ok(verifier.length >= 43 && verifier.length <= 128, `length ${verifier.length}`);
  assert.match(verifier, /^[A-Za-z0-9_-]+$/);
});

test("the authorize URL carries the challenge and never the verifier", () => {
  const verifier = makeVerifier();
  const state = makeState();
  const url = new URL(authorizeUrl({ state, verifier }));

  assert.equal(url.origin + url.pathname, "https://x.com/i/oauth2/authorize");
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("code_challenge"), challengeOf(verifier));
  assert.equal(url.searchParams.get("state"), state);
  assert.equal(
    url.searchParams.get("redirect_uri"),
    "https://www.courier.cash/api/x/callback",
  );
  // The whole point of PKCE: the secret half never leaves this server.
  assert.ok(!url.toString().includes(verifier));
});

test("the scopes asked for are read-only identity, and no more", () => {
  const scope = new URL(authorizeUrl({ state: "s", verifier: makeVerifier() })).searchParams.get(
    "scope",
  );
  assert.equal(scope, "users.read");
  assert.ok(!scope!.includes("write"));
  assert.ok(!scope!.includes("offline"));
  // Not an accident, and not a scope to re-add casually: `tweet.read` turns
  // X's consent screen into "all the posts you can view", which is a poor
  // thing to show somebody whose only business here is collecting money.
  assert.ok(!scope!.includes("tweet"));
});

// ── the session cookie ─────────────────────────────────────────────────────

test("a session this server signed reads back as the same handle", () => {
  const session = readSession(signSession(ALICE));
  assert.equal(session?.username, "alice");
  assert.equal(session?.id, "4242");
});

test("the handle in a session is lowercased on the way in", () => {
  const session = readSession(signSession({ id: "1", username: "ALICE" }));
  assert.equal(session?.username, "alice");
});

test("a session with the handle edited is refused", () => {
  const cookie = signSession(ALICE);
  const [body, mac] = cookie.split(".");
  const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  payload.u = "bob";
  const forged = `${Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")}.${mac}`;

  assert.equal(readSession(forged), null);
});

test("a session with the signature edited is refused", () => {
  const cookie = signSession(ALICE);
  const [body] = cookie.split(".");
  assert.equal(readSession(`${body}.not-the-signature`), null);
  assert.equal(readSession(body), null);
});

test("a session signed with another secret is refused", () => {
  const cookie = signSession(ALICE);
  const original = process.env.COURIER_SESSION_SECRET;
  process.env.COURIER_SESSION_SECRET = "a-different-secret";
  try {
    assert.equal(readSession(cookie), null);
  } finally {
    process.env.COURIER_SESSION_SECRET = original;
  }
});

test("an expired session is refused, however well signed", () => {
  const cookie = signSession(ALICE, Date.now() - 3 * 60 * 60 * 1000);
  assert.equal(readSession(cookie), null);
  // and the same cookie was valid at the moment it was signed
  assert.ok(readSession(cookie, Date.now() - 3 * 60 * 60 * 1000 + 1000));
});

test("nothing at all is not a session", () => {
  for (const value of [undefined, null, "", ".", "x", "x.", ".y"]) {
    assert.equal(readSession(value as string | null | undefined), null);
  }
});

test("an unsigned secret does not degrade to accepting everything", () => {
  const original = process.env.COURIER_SESSION_SECRET;
  process.env.COURIER_SESSION_SECRET = "";
  try {
    assert.throws(() => signSession(ALICE), /not configured|COURIER_SESSION_SECRET/);
  } finally {
    process.env.COURIER_SESSION_SECRET = original;
  }
});

// ── cookie plumbing ────────────────────────────────────────────────────────

test("the cookie is httpOnly, Lax and Secure where the site is https", () => {
  const header = cookieHeader(SESSION_COOKIE, "value", 900, true);
  assert.match(header, /^courier_x=value;/);
  assert.ok(header.includes("HttpOnly"));
  assert.ok(header.includes("SameSite=Lax"));
  assert.ok(header.includes("Secure"));
  assert.ok(header.includes("Max-Age=900"));
});

test("on plain http the Secure flag is left off, or the cookie never lands", () => {
  assert.ok(!cookieHeader(SESSION_COOKIE, "v", 900, false).includes("Secure"));
});

test("clearing a cookie is an immediate expiry", () => {
  assert.ok(clearCookie(SESSION_COOKIE, true).includes("Max-Age=0"));
});

test("the right cookie is picked out of a header with several", () => {
  const req = new Request("https://www.courier.cash/", {
    headers: { cookie: `other=1; ${SESSION_COOKIE}=wanted; another=2` },
  });
  assert.equal(readCookie(req, SESSION_COOKIE), "wanted");
  assert.equal(readCookie(req, "missing"), null);
});

test("a request carrying a valid session is read as that handle", () => {
  assert.equal(sessionOf(reqWithCookie(signSession(ALICE)))?.username, "alice");
  assert.equal(sessionOf(reqWithCookie("rubbish")), null);
  assert.equal(sessionOf(new Request("https://www.courier.cash/")), null);
});
