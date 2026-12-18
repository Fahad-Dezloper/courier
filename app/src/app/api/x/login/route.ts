import { ORIGIN, X_CONFIGURED } from "@/server/config";
import {
  HANDSHAKE_COOKIE,
  authorizeUrl,
  cookieHeader,
  makeState,
  makeVerifier,
} from "@/server/xauth";

/**
 * GET /api/x/login?next=/claim/<id>
 *
 * The way out to X. Mints the PKCE verifier and the `state`, parks both in a
 * ten-minute httpOnly cookie, and redirects.
 *
 * This is a navigation, not an API call: every failure has to end up as a
 * screen rather than as JSON, so an unconfigured deployment sends the browser
 * back where it came from with `?x=unavailable` instead of answering 503 into
 * an empty tab.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Where the browser may be sent afterwards: a path on this site and nothing
 *  else. `//evil.example` is a protocol-relative URL and a browser follows it
 *  off-site, which is how an open redirect is usually built. */
function safeNext(raw: string | null): string {
  if (!raw) return "/";
  if (!raw.startsWith("/") || raw.startsWith("//")) return "/";
  return raw;
}

export function GET(req: Request) {
  const url = new URL(req.url);
  const next = safeNext(url.searchParams.get("next"));
  const secure = ORIGIN().startsWith("https://");

  if (!X_CONFIGURED()) {
    return Response.redirect(`${ORIGIN()}${next}${next.includes("?") ? "&" : "?"}x=unavailable`, 302);
  }

  const state = makeState();
  const verifier = makeVerifier();

  const headers = new Headers({ location: authorizeUrl({ state, verifier }) });
  headers.append(
    "set-cookie",
    // state, verifier and destination travel together: all three are needed to
    // finish the handshake, and all three are worthless without the others.
    cookieHeader(
      HANDSHAKE_COOKIE,
      Buffer.from(JSON.stringify({ state, verifier, next }), "utf8").toString("base64url"),
      600,
      secure,
    ),
  );
  headers.set("cache-control", "no-store");

  return new Response(null, { status: 302, headers });
}
