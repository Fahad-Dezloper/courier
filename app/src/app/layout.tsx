import type { Metadata, Viewport } from "next";
import { Plus_Jakarta_Sans, Space_Grotesk } from "next/font/google";
import BottomBar from "@/components/BottomBar";
import { THEME_BOOT_SCRIPT } from "@/components/ThemeToggle";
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

export const metadata: Metadata = {
  title: "Courier · send money by link",
  description:
    "Send money as a link. The person who opens it needs no wallet, no app and no account.",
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
