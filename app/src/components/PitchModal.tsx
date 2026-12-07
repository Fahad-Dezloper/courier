"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Image from "next/image";
import { Arrow, Chevron, Close } from "./icons";

/* The deck is served as a static file from public/pitch.html, so this works
   on any deployment without a route. Every pitch entry point in the product
   reads this one constant; repoint it here if the deck moves to its own host. */
export const PITCH_HREF = "/pitch.html";

const SEEN_KEY = "courier.seenPitch.v1";

/* ── the deck, in preview ───────────────────────────────────────────────
   One card per slide of public/pitch.html, in document order. Each card
   carries that slide's own headline and its single strongest element — the
   figure, the flow, the plan — and nothing else. These are previews: a
   shrunken copy of a dense slide is unreadable at this size, so the cards
   echo the deck rather than reproduce it. Text is pulled from the deck; if
   the deck changes, change it here too.
   ──────────────────────────────────────────────────────────────────────── */

type Face =
  | { kind: "cover"; lede: string; foot?: string }
  | { kind: "figure"; figure: string; unit?: string; caption: string }
  | { kind: "bars"; figure: string; caption: string; bars: { h: number; l: string }[] }
  | { kind: "flow"; steps: { t: string; d: string }[] }
  | { kind: "rows"; rows: { t: string; v: string }[] }
  | { kind: "defs"; rows: { t: string; v: string }[] }
  | { kind: "grid"; items: string[] };

type Slide = { kicker?: string; head?: string; face: Face };

const SLIDES: Slide[] = [
  {
    face: {
      kind: "cover",
      lede: "Money that reaches people, not addresses.",
      foot: "courier.cash",
    },
    head: "Courier",
  },
  {
    kicker: "The problem",
    head: "Money only reaches people who are ready.",
    face: {
      kind: "grid",
      items: [
        "They need a wallet first",
        "Twelve words, no safety net",
        "A second coin for fees",
        "56 characters, one attempt",
        "Everyone sees everything",
        "The old way just works",
      ],
    },
  },
  {
    kicker: "Market",
    head: "The size of it.",
    face: {
      kind: "rows",
      rows: [
        { t: "1.3bn", v: "adults, no financial account" },
        { t: "68%", v: "of adults own a smartphone" },
        { t: "6.36%", v: "to send $200 home" },
        { t: "~$900bn", v: "remittances a year" },
      ],
    },
  },
  {
    kicker: "The solution",
    head: "Send a link. That’s it.",
    face: {
      kind: "flow",
      steps: [
        { t: "You send", d: "Pick an amount. Share the link." },
        { t: "They open it", d: "No app. No seed phrase. Five seconds." },
        { t: "They cash out", d: "Local currency, through a licensed anchor." },
      ],
    },
  },
  {
    kicker: "And more",
    head: "One link. Six things.",
    face: {
      kind: "grid",
      items: [
        "Send by link",
        "Send to a handle",
        "Private by default",
        "Comes back unclaimed",
        "Cash out locally",
        "Pass it onward",
      ],
    },
  },
  {
    kicker: "Why Stellar",
    head: "Only possible here.",
    /* These four labels are long, so they run inline with their value
       instead of sitting in a fixed column that would wrap them. */
    face: {
      kind: "defs",
      rows: [
        { t: "Claimable balances", v: "pay a key that doesn’t exist." },
        { t: "Sponsored reserves", v: "we fund their account." },
        { t: "SEP-24 anchors", v: "fiat out, KYC by the anchor." },
        { t: "No contract", v: "nothing to deploy or audit." },
      ],
    },
  },
  {
    kicker: "Competition",
    face: {
      kind: "figure",
      figure: "$4.40",
      caption: "Lumenia’s lifetime volume. 109 transfers. Fiat: not started.",
    },
  },
  {
    kicker: "How it earns",
    face: {
      kind: "bars",
      figure: "1%",
      caption: "From the sender. Receiving is free.",
      bars: [
        { h: 13, l: "$10k" },
        { h: 44, l: "$50k" },
        { h: 100, l: "$250k" },
      ],
    },
  },
  {
    kicker: "Opportunity",
    head: "Félix hid the chain. It worked.",
    face: {
      kind: "rows",
      rows: [
        { t: "$8bn", v: "processed" },
        { t: "6 million", v: "people" },
        { t: "$1.4bn", v: "valuation, 2026" },
        { t: "Zero wallets", v: "no seed phrase, no address" },
      ],
    },
  },
  {
    kicker: "Stellar India Launchpad · 15–30 Dec",
    head: "Fifteen days. Mainnet on day 10.",
    face: {
      kind: "rows",
      rows: [
        { t: "Day 1–3", v: "Claim engine on testnet" },
        { t: "Day 4–7", v: "The claim page" },
        { t: "Day 8–9", v: "Send flow and relayer caps" },
        { t: "Day 10–11", v: "Mainnet, capped, real USDC" },
        { t: "Day 12–15", v: "Anchor groundwork, proposal" },
      ],
    },
  },
  {
    head: "Send money to anyone.",
    face: { kind: "cover", lede: "Even if they have nothing." },
  },
  {
    head: "courier.cash",
    face: {
      kind: "cover",
      lede: "Stellar India Launchpad, Cohort 2.",
      foot: "Open the full deck",
    },
  },
];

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

function SlideFace({ face }: { face: Face }) {
  switch (face.kind) {
    case "cover":
      return (
        <>
          <p className="dc-lede">{face.lede}</p>
          {face.foot ? (
            <p className="dc-foot mono">
              {face.foot}
              <Arrow size={13} />
            </p>
          ) : null}
        </>
      );

    case "figure":
      return (
        <>
          <p className="dc-fig num">
            {face.figure}
            {face.unit ? <span className="dc-unit">{face.unit}</span> : null}
          </p>
          <p className="dc-cap">{face.caption}</p>
        </>
      );

    case "bars":
      return (
        <>
          <div className="dc-barwrap">
            <p className="dc-fig dc-fig-sm num">{face.figure}</p>
            <div className="dc-bars" aria-hidden="true">
              {face.bars.map((b, i) => (
                <span
                  key={b.l}
                  className={`dc-bar${i === face.bars.length - 1 ? " dc-bar-on" : ""}`}
                  style={{ height: `${b.h}%` }}
                >
                  <b className="num">{b.l}</b>
                </span>
              ))}
            </div>
          </div>
          <p className="dc-cap">{face.caption}</p>
        </>
      );

    case "flow":
      return (
        <ol className="dc-flow">
          {face.steps.map((s, i) => (
            <li key={s.t}>
              <span className="dc-n num">{i + 1}</span>
              <span>
                <b>{s.t}</b> {s.d}
              </span>
            </li>
          ))}
        </ol>
      );

    case "rows":
      return (
        <dl className="dc-rows">
          {face.rows.map((r) => (
            <div key={r.t}>
              <dt className="num">{r.t}</dt>
              <dd>{r.v}</dd>
            </div>
          ))}
        </dl>
      );

    case "defs":
      return (
        <dl className="dc-defs">
          {face.rows.map((r) => (
            <div key={r.t}>
              <dt>{r.t}</dt>
              <dd>{r.v}</dd>
            </div>
          ))}
        </dl>
      );

    case "grid":
      return (
        <ul className="dc-grid">
          {face.items.map((it) => (
            <li key={it}>{it}</li>
          ))}
        </ul>
      );
  }
}

/** The deck, as twelve swipeable previews. Any card opens the real deck. */
function DeckStrip() {
  const trackRef = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState(0);

  /* One card fills the track, so the step is the track's own width plus the
     gap between cards. Read from the DOM rather than hard-coded: the sheet is
     one width on a phone and another on a desktop. */
  const step = useCallback(() => {
    const el = trackRef.current;
    if (!el) return 1;
    const gap = Number.parseFloat(getComputedStyle(el).columnGap || "0") || 0;
    return el.clientWidth + gap;
  }, []);

  const onScroll = useCallback(() => {
    const el = trackRef.current;
    if (!el) return;
    setAt(Math.max(0, Math.min(SLIDES.length - 1, Math.round(el.scrollLeft / step()))));
  }, [step]);

  const go = useCallback(
    (i: number) => {
      const el = trackRef.current;
      if (!el) return;
      const next = Math.max(0, Math.min(SLIDES.length - 1, i));
      el.scrollTo({ left: next * step(), behavior: "smooth" });
      setAt(next);
    },
    [step],
  );

  return (
    <div className="deck">
      <div
        className="deck-track"
        ref={trackRef}
        onScroll={onScroll}
        role="group"
        aria-label="Pitch deck preview, 12 slides"
      >
        {SLIDES.map((s, i) => (
          <a
            key={i}
            className={`deckcard${s.face.kind === "cover" ? " deckcard-cover" : ""}`}
            href={PITCH_HREF}
            onClick={markSeen}
            aria-label={`Slide ${i + 1} of ${SLIDES.length}${
              s.head ? `: ${s.head.replace(/\.$/, "")}` : ""
            }. Opens the full deck.`}
          >
            <span className="deckcard-n num" aria-hidden="true">
              {String(i + 1).padStart(2, "0")}
            </span>
            {s.kicker ? <p className="dc-kicker">{s.kicker}</p> : null}
            {s.head ? <p className="dc-head">{s.head}</p> : null}
            <SlideFace face={s.face} />
          </a>
        ))}
      </div>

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
          {SLIDES.map((_, i) => (
            <span key={i} className={`deck-dot${i === at ? " deck-dot-on" : ""}`} />
          ))}
        </div>

        <p className="deck-count num" aria-live="polite">
          {at + 1} / {SLIDES.length}
        </p>

        <button
          type="button"
          className="deck-arrow"
          onClick={() => go(at + 1)}
          disabled={at === SLIDES.length - 1}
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
