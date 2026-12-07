"use client";

import { PITCH_HREF } from "./PitchModal";
import ThemeToggle from "./ThemeToggle";

/* ── the links out ──────────────────────────────────────────────────────
   Two of these are real: the repository and the deck. The rest are the
   pages this product will have and does not yet, kept here so the shape of
   the footer is settled now rather than renegotiated later. Each one is
   marked, and `todo` is what dims it and stops it navigating nowhere.
   ─────────────────────────────────────────────────────────────────────── */
type Link = { label: string; href: string; todo?: boolean; external?: boolean };

const LINKS: Link[] = [
  // TODO: point at the docs site once it exists.
  { label: "Docs", href: "#", todo: true },
  { label: "GitHub", href: "https://github.com/Fahad-Dezloper/courier", external: true },
  // TODO: swap for the real @courier handle once the account is claimed.
  { label: "X", href: "#", todo: true },
  // TODO: point at the founder page / Fahad's own site.
  { label: "Founder", href: "#", todo: true },
  { label: "Pitch", href: PITCH_HREF },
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
        {LINKS.map((l) =>
          l.todo ? (
            <span key={l.label} className="bottombar-link is-todo" aria-disabled="true">
              {l.label}
            </span>
          ) : (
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
          ),
        )}
      </nav>

      <ThemeToggle />
    </footer>
  );
}
