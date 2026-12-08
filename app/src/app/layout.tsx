import type { Metadata, Viewport } from "next";
import { Plus_Jakarta_Sans, Space_Grotesk } from "next/font/google";
import BottomBar from "@/components/BottomBar";
import { THEME_BOOT_SCRIPT } from "@/components/ThemeToggle";
import {
  OG_IMAGE,
  SITE_DESCRIPTION,
  SITE_TITLE,
  SITE_URL,
  SOCIAL_DESCRIPTION,
} from "@/lib/site";
import "./globals.css";

/* Two faces, one pairing.
   Space Grotesk carries every display line and — more to the point — every
   figure: its numerals are wide, flat-sided and unmistakable, which is what a
   product made almost entirely of amounts needs. Plus Jakarta Sans carries
   body copy, where the only job is to be read without noticing it.
   Both are wired to CSS variables in globals.css (--font-display /
   --font-sans), so the pairing is swapped in one place. */
const display = Space_Grotesk({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-space-grotesk",
});

const body = Plus_Jakarta_Sans({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-jakarta",
});

/* Everything a crawler, a link unfurler and a home screen need, in one place.
   The icons are not listed here on purpose: App Router picks up icon.png,
   apple-icon.png and favicon.ico from this folder by filename, and declaring
   them twice is how you end up with one of them going stale. */
export const metadata: Metadata = {
  // every relative URL below resolves against this, including the share card
  metadataBase: SITE_URL,
  title: {
    default: SITE_TITLE,
    // every other page says its own thing and gets the name appended
    template: "%s · Courier",
  },
  description: SITE_DESCRIPTION,
  applicationName: "Courier",
  alternates: { canonical: "/" },
  manifest: "/manifest.webmanifest",
  keywords: [
    "send money by link",
    "no wallet needed",
    "Stellar payments",
    "claimable balance",
    "cross-border payments",
    "crypto without a wallet",
  ],
  openGraph: {
    type: "website",
    url: "/",
    siteName: "Courier",
    // A preview already shows the site name beside it, so the card's own
    // title does not need to repeat it and can spend the room on the claim.
    title: "Send money to anyone, even if they have nothing",
    description: SOCIAL_DESCRIPTION,
    images: [OG_IMAGE],
    locale: "en_US",
  },
  twitter: {
    card: "summary_large_image",
    title: "Send money to anyone, even if they have nothing",
    description: SOCIAL_DESCRIPTION,
    images: [OG_IMAGE.url],
  },
  robots: {
    index: true,
    follow: true,
    googleBot: { index: true, follow: true, "max-image-preview": "large" },
  },
  formatDetection: { telephone: false, address: false, email: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 5,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f2f2f2" },
    { media: "(prefers-color-scheme: dark)", color: "#0a0a0a" },
  ],
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html
      lang="en"
      className={`${display.variable} ${body.variable}`}
      suppressHydrationWarning
    >
      <body>
        {/* First thing in the document: sets data-theme from the stored
            choice before anything is painted. */}
        <script
          dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }}
          suppressHydrationWarning
        />
        {children}
        {/* Standing footer on every surface: the links out, and the theme
            switch, which used to sit in the brandbar. */}
        <BottomBar />
      </body>
    </html>
  );
}
