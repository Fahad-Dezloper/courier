"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Image from "next/image";
import { Arrow, Chevron, Close } from "./icons";

/* The deck is served as a static file from public/pitch.html, so this works
   on any deployment without a route. Every pitch entry point in the product
   reads this one constant; repoint it here if the deck moves to its own host. */
export const PITCH_HREF = "/pitch.html";

const SEEN_KEY = "courier.seenPitch.v1";

export function hasSeenPitch(): boolean {
  try {
    return window.localStorage.getItem(SEEN_KEY) === "1";
  } catch {
    // private window or blocked site data: show the pitch, do not crash
    return false;
  }
}

function markSeen(): void {
  try {
    window.localStorage.setItem(SEEN_KEY, "1");
  } catch {
    /* ignore: nothing here depends on the write succeeding */
  }
}

/* ── the deck, embedded ─────────────────────────────────────────────────
   This used to be a hand-written set of cards that echoed the deck. Every
   time a slide changed, the echo drifted, and the preview ended up showing
   a deck that no longer existed. It now frames public/pitch.html itself, so
   there is exactly one copy of the deck and the preview cannot disagree
   with it.

   The deck is same-origin, so its sections can be read and scrolled
   directly — no postMessage handshake, and nothing to add to the deck,
   which stays a file that opens on its own.
   ──────────────────────────────────────────────────────────────────────── */
function DeckStrip() {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const detachRef = useRef<(() => void) | null>(null);
  const [at, setAt] = useState(0);
  const [count, setCount] = useState(0);

  const sections = useCallback((): HTMLElement[] => {
    const doc = frameRef.current?.contentDocument;
    if (!doc) return [];
    return Array.from(doc.querySelectorAll<HTMLElement>("section.s"));
  }, []);

  /* The slides are a scrolling column inside the frame, so the one being
     read is whichever section the middle of the frame is sitting in. */
  const onLoad = useCallback(() => {
    detachRef.current?.();

    const win = frameRef.current?.contentWindow;
    const list = sections();
    setCount(list.length);
    setAt(0);
    if (!win || list.length === 0) return;

    const onScroll = () => {
      const mid = win.scrollY + win.innerHeight / 2;
      let i = 0;
      list.forEach((el, k) => {
        if (el.offsetTop <= mid) i = k;
      });
      setAt(i);
    };

    win.addEventListener("scroll", onScroll, { passive: true });
    detachRef.current = () => win.removeEventListener("scroll", onScroll);
  }, [sections]);

  useEffect(() => () => detachRef.current?.(), []);

  const go = useCallback(
    (i: number) => {
      const win = frameRef.current?.contentWindow;
      const list = sections();
      if (!win || list.length === 0) return;
      const next = Math.max(0, Math.min(list.length - 1, i));
      // a little air above the slide, so it does not sit flush to the frame
      win.scrollTo({ top: Math.max(0, list[next].offsetTop - 12), behavior: "smooth" });
      setAt(next);
    },
    [sections],
  );

  return (
    <div className="deck">
      <iframe
        ref={frameRef}
        className="deck-frame"
        src={PITCH_HREF}
        title="Courier pitch deck"
        onLoad={onLoad}
      />

      <div className="deck-bar">
        <button
          type="button"
          className="deck-arrow"
          onClick={() => go(at - 1)}
          disabled={at === 0}
          aria-label="Previous slide"
        >
          <Chevron dir="left" size={15} />
        </button>

        <div className="deck-dots" aria-hidden="true">
          {Array.from({ length: count }, (_, i) => (
            <span key={i} className={`deck-dot${i === at ? " deck-dot-on" : ""}`} />
          ))}
        </div>

        <p className="deck-count num" aria-live="polite">
          {count ? `${at + 1} / ${count}` : " "}
        </p>

        <button
          type="button"
          className="deck-arrow"
          onClick={() => go(at + 1)}
          disabled={count === 0 || at === count - 1}
          aria-label="Next slide"
        >
          <Chevron size={15} />
        </button>
      </div>
    </div>
  );
}

type Props = {
  /** Fired once the pitch has been shown and put away. */
  onDismiss?: () => void;
};

/**
 * The pitch, opened on arrival before the visitor touches the product.
 * Shown once per browser; the send screen keeps a standing link to it.
 */
export default function PitchModal({ onDismiss }: Props) {
  // starts closed so the server and the first client paint agree
  const [open, setOpen] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);

  const dismiss = useCallback(() => {
    markSeen();
    setOpen(false);
    onDismiss?.();
  }, [onDismiss]);

  useEffect(() => {
    if (!hasSeenPitch()) setOpen(true);
  }, []);

  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") dismiss();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, dismiss]);

  if (!open) return null;

  return (
    <div
      className="scrim"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) dismiss();
      }}
    >
      <div
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="pitch-title"
      >
        <div className="sheet-head">
          <div className="sheet-brand">
            <Image
              className="mark mark-light"
              src="/courier-mark-4k.png"
              alt=""
              width={3767}
              height={4096}
              sizes="26px"
              style={{ height: 26, width: "auto" }}
              priority
            />
            <Image
              className="mark mark-dark"
              src="/courier-mark-4k-white.png"
              alt=""
              width={3767}
              height={4096}
              sizes="26px"
              style={{ height: 26, width: "auto" }}
              priority
            />
            <span className="wordmark">Courier</span>
          </div>

          {/* Three verbs at full strength in an otherwise grey line: the whole
              product, read in one glance, without a list. */}
          <p className="sheet-tag">
            <b>Send</b>, <b>request</b> and <b>claim</b> money from anyone,
            anywhere.
          </p>

          {/* Dismissing here is the same act as the old "Skip for now": it
              records the pitch as seen, so the standing link under the card
              is promoted afterwards. */}
          <button
            ref={closeRef}
            type="button"
            className="sheet-x"
            onClick={dismiss}
            aria-label="Close"
          >
            <Close size={17} />
          </button>
        </div>

        <h2 id="pitch-title" className="sheet-title">
          Money that reaches people, not addresses.
        </h2>

        <DeckStrip />

        <a className="btn btn-primary" href={PITCH_HREF} onClick={markSeen}>
          View pitch deck
          <Arrow size={15} />
        </a>
      </div>
    </div>
  );
}
