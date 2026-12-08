import type { Metadata } from "next";
import { OG_IMAGE } from "@/lib/site";

/* Kept under 125 characters so a link preview prints all of it rather than
   cutting the last clause mid-word. */
const DESCRIPTION =
  "Claim 3 testnet XLM on your phone in about thirty seconds. Real ledger, real mechanism, play money.";

/* The page itself is a client component and cannot export metadata, so the
   route's metadata lives in this layout. This is the URL behind the QR code
   on the last slide of the deck, so it is worth its own title and share card
   rather than inheriting the home page's. */
export const metadata: Metadata = {
  title: "Try it on testnet, no wallet needed",
  description: DESCRIPTION,
  alternates: { canonical: "/try" },
  openGraph: {
    type: "website",
    url: "/try",
    siteName: "Courier",
    title: "Try Courier on testnet",
    description: DESCRIPTION,
    images: [OG_IMAGE],
  },
  twitter: {
    card: "summary_large_image",
    title: "Try Courier on testnet",
    description: DESCRIPTION,
    images: [OG_IMAGE.url],
  },
};

export default function TryLayout({ children }: { children: React.ReactNode }) {
  return children;
}
