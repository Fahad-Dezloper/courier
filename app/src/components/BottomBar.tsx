"use client";

import ThemeToggle from "./ThemeToggle";
import { DOCS_URL, REPO_URL } from "@/lib/site";

/* ── the links out ──────────────────────────────────────────────────────
   Every link here goes somewhere. The footer used to hold placeholders for
   pages the product did not have, dimmed and marked `todo`; a dimmed link is
   still a promise, and the product is open source now, so what is left is the
   two things a reader actually wants: the source and the documentation.
   ─────────────────────────────────────────────────────────────────────── */
type Link = { label: string; href: string; external?: boolean };

const LINKS: Link[] = [
  /* The inbox is the one page a person cannot be sent a link to: somebody
     told them "I sent it on X" and that is all they have. It is linked from
     the send screen itself now, because "Your inbox" in a footer is the same
     as not existing — this is the second way in, not the only one, and it
     says what it does rather than what it is. */
  { label: "Claim with X", href: "/x" },
  { label: "Docs", href: DOCS_URL, external: true },
  { label: "GitHub", href: REPO_URL, external: true },
];

/**
 * The footer, pinned to the bottom of the viewport.
 *
 * The row of dots along its top edge is the page's own background grid,
 * brought up to full strength for one line: the bar reads as part of the
 * paper rather than a panel laid over it. --bar-h in globals.css is the
 * height every page reserves underneath itself, so nothing hides behind it.
 */
export default function BottomBar() {
  return (
    <footer className="bottombar">
      <span className="bottombar-perf" aria-hidden="true" />

      <nav className="bottombar-links" aria-label="Courier links">
        {LINKS.map((l) => (
          <a
            key={l.label}
            className="bottombar-link"
            href={l.href}
            {...(l.external
              ? { target: "_blank", rel: "noreferrer noopener" }
              : {})}
          >
            {l.label}
          </a>
        ))}
      </nav>

      <ThemeToggle />
    </footer>
  );
}
