"use client";

import { useEffect, useRef, useState } from "react";
import { Envelope } from "./icons";

const SEEN_KEY = "courier.seenIntro.v1";

const STEPS = [
  {
    title: "You send a link",
    body: "Type an amount and press send. You get a link plus a short passphrase to share however you like.",
  },
  {
    title: "They open it, no wallet needed",
    body: "No app to install, no account to make, nothing to sign up for. They type the passphrase and the money is theirs.",
  },
  {
    title: "They keep it, pass it on, or cash out",
    body: "It is theirs to hold, send onward to someone else, or turn into local money. If nobody claims it, it comes back to you.",
  },
];

function hasSeen(): boolean {
  try {
    return window.localStorage.getItem(SEEN_KEY) === "1";
  } catch {
    // private window or blocked site data: show the intro, do not crash
    return false;
  }
}

function markSeen(): void {
  try {
    window.localStorage.setItem(SEEN_KEY, "1");
  } catch {
    /* ignore */
  }
}

export default function FirstRunModal() {
  // starts closed so the server and the first client paint agree
  const [open, setOpen] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!hasSeen()) setOpen(true);
  }, []);

  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") dismiss();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  function dismiss() {
    markSeen();
    setOpen(false);
  }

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
        aria-labelledby="intro-title"
      >
        <div className="row" style={{ gap: 9 }}>
          <span style={{ color: "var(--stamp)", display: "grid" }}>
            <Envelope size={20} />
          </span>
          <span className="wordmark">Courier</span>
        </div>

        <h2
          id="intro-title"
          style={{
            margin: "14px 0 0",
            fontSize: 21,
            fontWeight: 700,
            letterSpacing: "-0.02em",
          }}
        >
          Send money to someone who has nothing set up
        </h2>

        <ol className="steps">
          {STEPS.map((s, i) => (
            <li className="step" key={s.title}>
              <span className="step-n num">{i + 1}</span>
              <div>
                <p className="step-t">{s.title}</p>
                <p className="step-d">{s.body}</p>
              </div>
            </li>
          ))}
        </ol>

        <button ref={closeRef} className="btn btn-primary" onClick={dismiss}>
          Start sending
        </button>
      </div>
    </div>
  );
}
