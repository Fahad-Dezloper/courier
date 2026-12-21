import "server-only";

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import { ApiError } from "./errors.ts";
import {
  SESSION_SECRET,
  SESSION_TTL_MS,
  X_CALLBACK_URL,
  X_CLIENT_ID,
  X_CLIENT_SECRET,
} from "./config.ts";

/**
 * Proving that a browser belongs to a particular X account.
 *
 * OAuth 2.0 authorisation code with PKCE, which is the only user-context grant
 * X offers. The flow, in the order it happens:
 *
 *   1. /api/x/login mints a random `state` and a PKCE `verifier`, puts both in
 *      a short-lived httpOnly cookie, and redirects to X with the verifier's
 *      SHA-256 challenge.
 *   2. X sends the browser back to /api/x/callback with `code` and `state`.
 *   3. The callback checks `state` against the cookie — this is what stops a
 *      stranger from pasting their own authorisation code into somebody else's
 *      browser — exchanges the code for a token, and asks X who it belongs to.
 *   4. The username comes back from GET /2/users/me, which is the *only* fact
 *      this product wants from X. The access token is used once, here, and
 *      never stored: nothing in Courier posts, reads, or follows.
 *
 * What is kept is a signed cookie saying "this browser proved it is @alice",
 * good for fifteen minutes. It is a claim of identity, not an X credential,
 * and it cannot be exchanged for one.
 */

const AUTHORIZE_URL = "https://x.com/i/oauth2/authorize";
const TOKEN_URL = "https://api.x.com/2/oauth2/token";
const ME_URL = "https://api.x.com/2/users/me";

/** Read the handle and nothing else.
 *
 *  `tweet.read` is here under protest and must stay. The common explanation
 *  is that `GET /2/users/me` only needs it for the `most_recent_tweet_id` and
 *  `pinned_tweet_id` expansions, which this call never asks for — so dropping
 *  it looks safe. It is not. Tried against production on 2026-12-21 with
 *  `scope=users.read` alone: X showed a pleasantly narrow consent screen,
 *  issued a token, and then answered `/2/users/me` with a bare 403 Forbidden.
 *  The scope is required for the endpoint, not for the fields.
 *
 *  The cost is paid on X's consent screen, which tells the recipient this app
 *  can read "all the posts you can view". Courier never does — the token is
 *  used once, for the username, and never stored — but the screen says what
 *  it says, so the page that sends people there says so too rather than
 *  letting X appear to catch us in a lie. */
const SCOPES = "users.read tweet.read";

/** X gives an authorisation code thirty seconds to live, so every network call
 *  in this file is on a short leash. A hung token exchange is a dead flow. */
const X_TIMEOUT_MS = 10_000;

export const SESSION_COOKIE = "courier_x";
export const HANDSHAKE_COOKIE = "courier_x_pkce";

export type XIdentity = {
  /** X's own numeric id. Stable across renames; what a future version should
   *  bind a send to, once resolving a handle to an id is affordable. */
  id: string;
  /** Lowercased, because every comparison in this product is lowercased. */
  username: string;
};

// ── PKCE and the redirect out ──────────────────────────────────────────────

export function makeVerifier(): string {
  return randomBytes(32).toString("base64url");
}

export function challengeOf(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

export function makeState(): string {
  return randomBytes(16).toString("base64url");
}

export function authorizeUrl({
  state,
  verifier,
}: {
  state: string;
  verifier: string;
}): string {
  const url = new URL(AUTHORIZE_URL);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", X_CLIENT_ID());
  url.searchParams.set("redirect_uri", X_CALLBACK_URL());
  url.searchParams.set("scope", SCOPES);
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", challengeOf(verifier));
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

// ── the exchange, and the one question we ask X ────────────────────────────

/**
 * Code in, identity out. Two calls to X and no state kept between them.
 *
 * Every failure is folded into one error: the caller is a browser coming back
 * from a redirect, and the difference between "X refused the code" and "X was
 * slow" is not something a recipient can act on. The detail goes to the log.
 */
export async function identify(code: string, verifier: string): Promise<XIdentity> {
  const basic = Buffer.from(`${X_CLIENT_ID()}:${X_CLIENT_SECRET()}`).toString("base64");

  const tokenRes = await fetch(TOKEN_URL, {
    method: "POST",
    headers: {
      authorization: `Basic ${basic}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: X_CALLBACK_URL(),
      code_verifier: verifier,
      // Harmless for a confidential client, and required the moment this app
      // is ever registered as a public one.
      client_id: X_CLIENT_ID(),
    }),
    cache: "no-store",
    signal: AbortSignal.timeout(X_TIMEOUT_MS),
  }).catch((err: unknown) => {
    throw signInFailed(`token request failed: ${String(err)}`);
  });

  if (!tokenRes.ok) {
    throw signInFailed(`token endpoint ${tokenRes.status}: ${await safeBody(tokenRes)}`);
  }

  const token = (await tokenRes.json().catch(() => null)) as {
    access_token?: string;
  } | null;
  if (!token?.access_token) throw signInFailed("token response carried no access_token");

  const meRes = await fetch(ME_URL, {
    headers: { authorization: `Bearer ${token.access_token}` },
    cache: "no-store",
    signal: AbortSignal.timeout(X_TIMEOUT_MS),
  }).catch((err: unknown) => {
    throw signInFailed(`users/me failed: ${String(err)}`);
  });

  if (!meRes.ok) {
    throw signInFailed(`users/me ${meRes.status}: ${await safeBody(meRes)}`);
  }

  const me = (await meRes.json().catch(() => null)) as {
    data?: { id?: string; username?: string };
  } | null;

  const id = me?.data?.id;
  const username = me?.data?.username;
  if (!id || !username) throw signInFailed("users/me carried no username");

  return { id, username: username.toLowerCase() };
}

function signInFailed(detail: string): ApiError {
  return new ApiError(
    "x_sign_in_failed",
    "X did not confirm who you are. Nothing was moved — try signing in again.",
    502,
    detail,
  );
}

async function safeBody(res: Response): Promise<string> {
  try {
    return (await res.text()).slice(0, 300);
  } catch {
    return "<unreadable>";
  }
}

// ── the session cookie ─────────────────────────────────────────────────────

type SessionPayload = { i: string; u: string; e: number };

/**
 * `base64url(json).hmac`. A signed statement, not an encrypted one: it holds a
 * public handle and an expiry, so hiding it would buy nothing, and a reader
 * who could decrypt it could equally read the screen it is sitting in front
 * of. What matters is that it cannot be *written* by anyone but this server.
 */
export function signSession(identity: XIdentity, now = Date.now()): string {
  const payload: SessionPayload = {
    i: identity.id,
    u: identity.username.toLowerCase(),
    e: now + SESSION_TTL_MS(),
  };
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${body}.${mac(body)}`;
}

/** The signed statement back, or null for anything that is not exactly one. */
export function readSession(raw: string | undefined | null, now = Date.now()): XIdentity | null {
  if (!raw) return null;
  const dot = raw.indexOf(".");
  if (dot <= 0) return null;

  const body = raw.slice(0, dot);
  const given = raw.slice(dot + 1);
  const expected = mac(body);

  const a = Buffer.from(given, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  let payload: SessionPayload;
  try {
    payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return null;
  }

  if (typeof payload?.u !== "string" || typeof payload?.e !== "number") return null;
  if (!Number.isFinite(payload.e) || payload.e <= now) return null;

  return { id: String(payload.i ?? ""), username: payload.u.toLowerCase() };
}

function mac(body: string): string {
  const secret = SESSION_SECRET();
  if (secret === "") {
    // An unset signing secret must not degrade to "every cookie is valid".
    throw new ApiError(
      "server_misconfigured",
      "Signing in with X is not configured on this deployment.",
      503,
      "COURIER_SESSION_SECRET is not set",
    );
  }
  return createHmac("sha256", secret).update(body).digest("base64url");
}

// ── cookie plumbing ────────────────────────────────────────────────────────

/**
 * `SameSite=Lax` is doing real work here, not ceremony. The claim endpoint is
 * a POST authorised by this cookie alone; Lax means a browser will not attach
 * it to a cross-site POST, so a page on another origin cannot make a
 * recipient's browser collect money into an account that page chose. The
 * Origin check in the route is the belt to this cookie's braces.
 *
 * Lax rather than Strict because the cookie is set during a redirect *back*
 * from x.com, and Strict would withhold it on exactly that navigation.
 */
export function cookieHeader(
  name: string,
  value: string,
  maxAgeSeconds: number,
  secure: boolean,
): string {
  const parts = [
    `${name}=${value}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function clearCookie(name: string, secure: boolean): string {
  return cookieHeader(name, "", 0, secure);
}

/** Next's own cookie helper is request-scoped and this module is called from
 *  places that only have a `Request`; parsing the header is simpler than
 *  threading the framework's context through. */
export function readCookie(req: Request, name: string): string | null {
  const header = req.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

export function sessionOf(req: Request): XIdentity | null {
  return readSession(readCookie(req, SESSION_COOKIE));
}
