"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Image from "next/image";
import { Arrow } from "./icons";

/* The deck is served as a static file from public/pitch.html, so this works
   on any deployment without a route. Every pitch entry point in the product
   reads this one constant; repoint it here if the deck moves to its own host. */
export const PITCH_HREF = "/pitch.html";

const SEEN_KEY = "courier.seenPitch.v1";

const POINTS = [
  {
    k: "What it is",
    v: "Send money to anyone. They do not need a wallet, an app, or a single cent to receive it. They open a link and the money is theirs. If nobody claims it, it comes back to you.",
  },
  {
    k: "Why only on Stellar",
    v: "Value can be addressed to a key that does not exist yet, and we create and fund the recipient's account for them. No smart contract to deploy or audit.",
  },
  {
    k: "Status",
    v: "Live on Stellar testnet. This interface is a working preview.",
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
  const firstRef = useRef<HTMLAnchorElement>(null);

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
    firstRef.current?.focus();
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
        <div className="row" style={{ gap: 9 }}>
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

        <h2 id="pitch-title" className="sheet-title">
          Payments that don&rsquo;t wait for a wallet.
        </h2>

        <ul className="pitchpoints">
          {POINTS.map((p) => (
            <li key={p.k}>
              <p className="pitchpoint-k">{p.k}</p>
              <p className="pitchpoint-v">{p.v}</p>
            </li>
          ))}
        </ul>

        <div className="stack">
          <a
            ref={firstRef}
            className="btn btn-primary"
            href={PITCH_HREF}
            onClick={markSeen}
          >
            Read the full pitch
            <Arrow size={15} />
          </a>
          <button className="btn btn-quiet" onClick={dismiss}>
            Skip for now
          </button>
        </div>
      </div>
    </div>
  );
}
