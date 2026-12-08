import type { Metadata } from "next";
import { OG_IMAGE } from "@/lib/site";

const DESCRIPTION =
  "Open the link and pick it up. No wallet, no app and no account to create.";

/**
 * A claim URL is a bearer link, so this route opts out of search entirely.
 * The half that can actually move the money rides in the fragment and never
 * leaves the browser, so an indexed page could not be claimed from — but the
 * path still names a live claimable balance, and a search engine holding a
 * list of those is a map of where the unclaimed money is sitting.
 *
 * `canonical: null` drops the one the root layout sets. Inherited, it would
 * have every claim page declare the home page as its true address, which is
 * not what a canonical means.
 *
 * The share card is kept, and rewritten for the person receiving the link.
 * These links are sent through chat apps on purpose, so an unfurl is wanted:
 * it tells the recipient the link is what it claims to be. It carries the
 * same picture every other page does and names no amount, no sender and no
 * balance, so nothing private is painted into a conversation.
 */
export const metadata: Metadata = {
  title: "Claim your money",
  description: DESCRIPTION,
  alternates: { canonical: null },
  robots: {
    index: false,
    follow: false,
    nocache: true,
    googleBot: { index: false, follow: false, noimageindex: true },
  },
  openGraph: {
    type: "website",
    siteName: "Courier",
    title: "Someone sent you money",
    description: DESCRIPTION,
    images: [OG_IMAGE],
  },
  twitter: {
    card: "summary_large_image",
    title: "Someone sent you money",
    description: DESCRIPTION,
    images: [OG_IMAGE.url],
  },
};

export default function ClaimLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}
