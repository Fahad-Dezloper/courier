import { ORIGIN, X_CONFIGURED } from "@/server/config";
import { SESSION_COOKIE, clearCookie, sessionOf } from "@/server/xauth";
import { ok } from "@/server/respond";

/**
 * GET  /api/x/me   — who this browser has proved it is, if anyone.
 * POST /api/x/me   — sign out: drop the cookie.
 *
 * Deliberately says nothing about X beyond the handle. The session holds no
 * token, so there is nothing else it could say.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(req: Request) {
  const identity = sessionOf(req);
  return ok({
    configured: X_CONFIGURED(),
    username: identity?.username ?? null,
  });
}

export function POST() {
  const headers = new Headers({ "cache-control": "no-store" });
  headers.append("set-cookie", clearCookie(SESSION_COOKIE, ORIGIN().startsWith("https://")));
  return new Response(JSON.stringify({ username: null }), {
    status: 200,
    headers: (() => {
      headers.set("content-type", "application/json");
      return headers;
    })(),
  });
}
