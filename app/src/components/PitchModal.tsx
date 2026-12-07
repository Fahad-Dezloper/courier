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
      lede: "Payments that don’t wait for a wallet.",
      foot: "courier.cash",
    },
    head: "Courier",
  },
  {
    kicker: "The problem",
    head: "Money can only reach people who are already set up.",
    face: {
      kind: "figure",
      figure: "6.36%",
      caption:
        "to send $200 through Western Union. Almost 15% through a bank. The old rails keep winning because they deliver to a person, not to an address.",
    },
  },
  {
    kicker: "The size of it",
    head: "They have the phone. They don’t have the account.",
    face: {
      kind: "rows",
      rows: [
        { t: "1.3bn", v: "Adults with no financial account at all" },
        { t: "68%", v: "Of adults worldwide own a smartphone" },
        { t: "~$900bn", v: "Moved in remittances every year" },
      ],
    },
  },
  {
    kicker: "The solution",
    head: "Send a link. That’s the whole thing.",
    face: {
      kind: "flow",
      steps: [
        {
          t: "You send",
          d: "Pick an amount, share the link anywhere. The money leaves your balance at once.",
        },
        {
          t: "They open it",
          d: "No app, no seed phrase. An account is made for them in five seconds, and Courier pays for it.",
        },
        {
          t: "They keep it, or cash out",
          d: "Hold it, pass it on, or withdraw through a licensed Stellar anchor.",
        },
      ],
    },
  },
  {
    kicker: "And more than that",
    head: "One link. Six things it can do.",
    face: {
      kind: "grid",
      items: [
        "Send by link",
        "Send to a handle",
        "Private by default",
        "Comes back if unclaimed",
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
        { t: "Claimable balances", v: "address value to a key that does not exist yet." },
        { t: "Sponsored reserves", v: "create their account at zero balance." },
        { t: "SEP-24 anchors", v: "one protocol for fiat out. The anchor does the KYC." },
        { t: "No contract", v: "nothing to deploy, nothing to audit." },
      ],
    },
  },
  {
    kicker: "Competition, honestly",
    face: {
      kind: "figure",
      figure: "$4.40",
      caption:
        "Lumenia’s lifetime volume across 109 transfers. Same architecture, Stellar mainnet, one solo builder. Its own roadmap says fiat is not started. That is the opening.",
    },
  },
  {
    kicker: "How it earns",
    face: {
      kind: "bars",
      figure: "1%",
      caption:
        "Charged to the sender, capped. Receiving is always free. The comparison is Western Union at 6.36%, not a free swap.",
      bars: [
        { h: 13, l: "$10k" },
        { h: 44, l: "$50k" },
        { h: 100, l: "$250k" },
      ],
    },
  },
  {
    kicker: "Opportunity",
    head: "One consumer crypto payments company has really worked.",
    face: {
      kind: "figure",
      figure: "0",
      unit: "wallets",
      caption:
        "Félix moved $8bn for 6 million people and was valued at $1.4bn. Its users never saw a seed phrase, an address or a token.",
    },
  },
  {
    kicker: "Stellar India Launchpad · 15–30 Dec",
    head: "What ships in 15 days",
    face: {
      kind: "rows",
      rows: [
        { t: "Day 1–3", v: "Claim engine on testnet" },
        { t: "Day 4–8", v: "The claim page, used unaided" },
        { t: "Day 9–11", v: "Send flow and relayer caps" },
        { t: "Day 12–13", v: "Mainnet, capped, real USDC" },
        { t: "Day 14–15", v: "Anchor groundwork, proposal" },
      ],
    },
  },
  {
    head: "Send money to anyone.",
    face: { kind: "cover", lede: "Even if they have nothing at all." },
  },
  {
    head: "courier.cash",
    face: {
      kind: "cover",
      lede: "Stellar India Launchpad, Cohort 2. Built by a Stellar India Ambassador.",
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
          <Image
            className="mark mark-light"
            src="/courier-mark-4k.png"
            alt=""
            width={3767}
            height={4096}
            sizes="24px"
            style={{ height: 24, width: "auto" }}
            priority
          />
          <Image
            className="mark mark-dark"
            src="/courier-mark-4k-white.png"
            alt=""
            width={3767}
            height={4096}
            sizes="24px"
            style={{ height: 24, width: "auto" }}
            priority
          />
          <span className="wordmark">Courier</span>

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
          Send money to anyone, even if they have no wallet at all.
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
