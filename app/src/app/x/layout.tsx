import type { Metadata } from "next";
import { OG_IMAGE } from "@/lib/site";

const DESCRIPTION =
  "Sign in with X and collect anything that has been sent to your handle.";

/**
 * The inbox is per-person and signed-in, so there is nothing here for a
 * crawler: every visit without a session shows the same empty door. Indexing
 * it would only produce a page that says "sign in" in a search result.
 */
export const metadata: Metadata = {
  title: "Your X inbox",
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
    title: "Money sent to your X handle",
    description: DESCRIPTION,
    images: [OG_IMAGE],
  },
  twitter: {
    card: "summary_large_image",
    title: "Money sent to your X handle",
    description: DESCRIPTION,
    images: [OG_IMAGE.url],
  },
};

export default function XLayout({ children }: { children: React.ReactNode }) {
  return children;
}
