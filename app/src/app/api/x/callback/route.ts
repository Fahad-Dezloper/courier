import { ORIGIN, SESSION_TTL_MS, X_CONFIGURED } from "@/server/config";
import {
  HANDSHAKE_COOKIE,
  SESSION_COOKIE,
  clearCookie,
  cookieHeader,
  identify,
  readCookie,
  signSession,
} from "@/server/xauth";

/**
 * GET /api/x/callback?code=…&state=…
 *
 * Where X sends the browser back. Three things have to be true before anybody
 * is called @alice by this server:
 *
 *   1. the handshake cookie is present — this browser started the flow;
 *   2. the `state` in the URL matches the one in that cookie — the code was
 *      issued to *this* browser, not pasted in by someone else;
 *   3. X answers GET /2/users/me with a username when shown the code.
 *
 * The result is a fifteen-minute signed cookie holding a handle. The access
 * token X returned is used once, here, and dropped.
 *
 * Every outcome is a redirect, because the caller is a browser mid-navigation.
 * Failures land back on the page the flow started from with `?x=…`, which the
 * claim screen renders as a sentence.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

type Handshake = { state?: string; verifier?: string; next?: string };

function readHandshake(req: Request): Handshake | null {
  const raw = readCookie(req, HANDSHAKE_COOKIE);
  if (!raw) return null;
  try {
    return JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as Handshake;
  } catch {
    return null;
  }
}

function back(next: string, params: Record<string, string>, extra?: string[]): Response {
  const url = new URL(`${ORIGIN()}${next.startsWith("/") ? next : "/"}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);

  const headers = new Headers({ location: url.toString(), "cache-control": "no-store" });
  for (const cookie of extra ?? []) headers.append("set-cookie", cookie);
  return new Response(null, { status: 302, headers });
}

export async function GET(req: Request) {
  const secure = ORIGIN().startsWith("https://");
  const url = new URL(req.url);
  const handshake = readHandshake(req);
  const next = handshake?.next && handshake.next.startsWith("/") ? handshake.next : "/";
  const drop = clearCookie(HANDSHAKE_COOKIE, secure);

  if (!X_CONFIGURED()) return back(next, { x: "unavailable" }, [drop]);

  // The user pressed Cancel on X's own screen. Not an error worth a sentence
  // about something going wrong: they simply did not sign in.
  if (url.searchParams.get("error")) return back(next, { x: "cancelled" }, [drop]);

  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");

  if (!code || !state || !handshake?.state || !handshake?.verifier) {
    return back(next, { x: "failed" }, [drop]);
  }
  if (state !== handshake.state) {
    // Mismatched state is the one failure here that means somebody tried
    // something, rather than something going wrong.
    return back(next, { x: "failed" }, [drop]);
  }

  try {
    const identity = await identify(code, handshake.verifier);
    return back(next, { x: "ok" }, [
      drop,
      cookieHeader(
        SESSION_COOKIE,
        signSession(identity),
        Math.floor(SESSION_TTL_MS() / 1000),
        secure,
      ),
    ]);
  } catch (err) {
    console.error("[courier] x callback", err);
    return back(next, { x: "failed" }, [drop]);
  }
}
