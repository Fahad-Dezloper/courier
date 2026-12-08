/**
 * One place that knows where the product lives.
 *
 * This is the apex-or-www question, and it has a right answer rather than a
 * preference: whichever host actually serves the site is the one that belongs
 * in a canonical tag and in an Open Graph URL. Today `courier.cash` redirects
 * to `www.courier.cash`, so www is it. If that redirect is ever flipped in the
 * Vercel dashboard so the apex serves and www redirects, change this one line
 * and the canonical tags, the share card URL, the sitemap and robots.txt all
 * follow.
 */
export const SITE_ORIGIN = "https://www.courier.cash";

export const SITE_URL = new URL(SITE_ORIGIN);

/** What Courier is, in the length a search result will actually print. */
export const SITE_DESCRIPTION =
  "Send money as a link. Whoever opens it needs no wallet, no app and no account. If they never open it, it comes back to you. Built on Stellar.";

/** The share card, 1200x630. Regenerate from brand/og-source.html. */
export const OG_IMAGE = {
  url: "/og.png",
  width: 1200,
  height: 630,
  alt: "Courier. Money that reaches people, not addresses.",
} as const;
