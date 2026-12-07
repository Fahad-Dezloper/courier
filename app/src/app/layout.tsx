import type { Metadata, Viewport } from "next";
import { Figtree } from "next/font/google";
import { THEME_BOOT_SCRIPT } from "@/components/ThemeToggle";
import "./globals.css";

const figtree = Figtree({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-figtree",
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
    <html lang="en" className={figtree.variable} suppressHydrationWarning>
      <body>
        {/* First thing in the document: sets data-theme from the stored
            choice before anything is painted. */}
        <script
          dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }}
          suppressHydrationWarning
        />
        {children}
      </body>
    </html>
  );
}
