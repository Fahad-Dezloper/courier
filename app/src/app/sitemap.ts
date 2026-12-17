import type { MetadataRoute } from "next";
import { SITE_ORIGIN } from "@/lib/site";

/**
 * Served at /sitemap.xml.
 *
 * One public surface and no more: the product itself. The documentation lives
 * in the repository and is indexed where it is served from, not from here, and
 * claim pages are per-recipient and excluded in robots.ts.
 */
export default function sitemap(): MetadataRoute.Sitemap {
  const now = new Date();
  return [
    { url: `${SITE_ORIGIN}/`, lastModified: now, changeFrequency: "weekly", priority: 1 },
  ];
}
