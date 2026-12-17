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

/** The source. Public, MIT, and the only place the mechanic is authoritative. */
export const REPO_URL = "https://github.com/Fahad-Dezloper/courier";

/**
 * The documentation.
 *
 * The pages are Mintlify MDX under `docs/` in the repository, which GitHub
 * renders today. Once the Mintlify project is connected to this repo it serves
 * them at its own host, and this becomes `https://docs.courier.cash` — one line,
 * and the footer follows.
 */
export const DOCS_URL = `${REPO_URL}/tree/main/docs`;

/**
 * The title, at the length a result row can actually print. Google gives a
 * title about 580px, which runs out near 60 characters; under about 40 and
 * the row is shorter than its neighbours for no reason.
 */
export const SITE_TITLE =
  "Courier · send money by link. No wallet, no app needed.";

/**
 * Two descriptions, because the two places have different budgets.
 *
 * A search result prints about 155 characters, so this one can afford the
 * full argument.
 */
export const SITE_DESCRIPTION =
  "Send money as a link. Whoever opens it needs no wallet, no app and no account. If they never open it, it comes back to you. Built on Stellar.";

/**
 * A link preview is tighter, and tightest on a phone: most unfurlers show
 * around 125 characters and cut the rest mid-word. So this is the same claim
 * with the subordinate clauses taken out, and it ends on a full stop rather
 * than on an ellipsis someone else chose.
 */
export const SOCIAL_DESCRIPTION =
  "Send money as a link. No wallet, no app, no account. Unclaimed money comes back to you. Built on Stellar.";

/** The share card, 1200x630. Regenerate from brand/og-source.html. */
export const OG_IMAGE = {
  url: "/og.png",
  width: 1200,
  height: 630,
  alt: "Courier. Send money to anyone, even if they have nothing.",
} as const;
