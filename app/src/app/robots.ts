import type { MetadataRoute } from "next";
import { SITE_ORIGIN } from "@/lib/site";

/**
 * Served at /robots.txt.
 *
 * /claim/* is disallowed deliberately. A claim URL is a bearer link: the
 * secret half rides in the fragment and never reaches a server, but the path
 * still names a live claimable balance, and a crawled, indexed list of them
 * is not something to hand anybody. /api/* is disallowed because there is
 * nothing there for a reader and several endpoints spend float. /x is the
 * signed-in inbox: to a crawler it is one page saying "sign in", and indexing
 * that only produces a search result nobody wants.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [{ userAgent: "*", allow: "/", disallow: ["/api/", "/claim/", "/x"] }],
    sitemap: `${SITE_ORIGIN}/sitemap.xml`,
    host: SITE_ORIGIN,
  };
}
