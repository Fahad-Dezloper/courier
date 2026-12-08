import type { MetadataRoute } from "next";
import { SITE_ORIGIN } from "@/lib/site";

/**
 * Served at /sitemap.xml.
 *
 * Three public surfaces and no more: the product, the faucet, and the deck.
 * Claim pages are per-recipient and excluded in robots.ts.
 */
export default function sitemap(): MetadataRoute.Sitemap {
  const now = new Date();
  return [
    { url: `${SITE_ORIGIN}/`, lastModified: now, changeFrequency: "weekly", priority: 1 },
    { url: `${SITE_ORIGIN}/try`, lastModified: now, changeFrequency: "monthly", priority: 0.8 },
    {
      url: `${SITE_ORIGIN}/pitch.html`,
      lastModified: now,
      changeFrequency: "monthly",
      priority: 0.6,
    },
  ];
}
