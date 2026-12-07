"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import Image from "next/image";
import PitchModal, { PITCH_HREF, hasSeenPitch } from "@/components/PitchModal";
import CopyRow from "@/components/CopyRow";
import Numpad, { applyKey, clean, type PadKey } from "@/components/Numpad";
import { Arrow, Lock } from "@/components/icons";
import {
  CourierError,
  createClaim,
  getSenderLabel,
  setSenderLabel,
  type CreateClaimResult,
} from "@/lib/courier";
import { copyText, explorerTx, money, moneyShort, shortId } from "@/lib/format";

const QUICK = [5, 10, 25, 100];

const EXPIRY = [
  { hours: 24, label: "24 hours" },
  { hours: 72, label: "3 days" },
  { hours: 168, label: "7 days" },
];

type Tab = "link" | "x";

const TABS: { id: Tab; label: string }[] = [
  { id: "link", label: "Link" },
  { id: "x", label: "X" },
];

export default function SendPage() {
  const [tab, setTab] = useState<Tab>("link");
  const [handle, setHandle] = useState("");
  const [amount, setAmount] = useState("");
  const [expiresInHours, setExpiresInHours] = useState(72);
  const [sender, setSender] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreateClaimResult | null>(null);
  const [createdAmount, setCreatedAmount] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  const [pitchRead, setPitchRead] = useState(false);
  const toastTimer = useRef<number | null>(null);

  const say = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 1900);
  }, []);

  useEffect(() => {
    setSender(getSenderLabel());
    // A returning visitor has already had the modal, so the standing
    // link to the pitch is the only thing left pointing at it.
    if (hasSeenPitch()) setPitchRead(true);
  }, []);

  const numeric = useMemo(() => Number.parseFloat(amount), [amount]);
  const valid = Number.isFinite(numeric) && numeric > 0;

  /* The $ sits next to the digits, not at a fixed offset, so the input is
     measured against a hidden mirror of its own text. */
  const sizerRef = useRef<HTMLSpanElement>(null);
  const [inputWidth, setInputWidth] = useState(40);

  const measure = useCallback(() => {
    const el = sizerRef.current;
    if (el) setInputWidth(Math.ceil(el.getBoundingClientRect().width) + 2);
  }, []);

  useLayoutEffect(measure, [measure, amount]);

  useEffect(() => {
    // the webfont lands after first paint and changes every advance width
    let live = true;
    document.fonts?.ready.then(() => {
      if (live) measure();
    });
    return () => {
      live = false;
    };
  }, [measure]);

  function onAmountChange(raw: string) {
    setAmount(clean(raw));
    setError(null);
  }

  /* The pad and the quick chips write the same state the field does, so all
     three are always showing the same number. */
  const onPad = useCallback((key: PadKey) => {
    setAmount((a) => applyKey(a, key));
    setError(null);
  }, []);

  function onSenderChange(value: string) {
    setSender(value);
    setSenderLabel(value);
  }

  const onSend = useCallback(async () => {
    if (tab !== "link" || !valid || sending) return;
    setSending(true);
    setError(null);
    try {
      const result = await createClaim({ amount: numeric, expiresInHours });
      setCreated(result);
      setCreatedAmount(numeric);
    } catch (e) {
      // The engine's refusals are written in sentences a stranger can read
      // (the float is empty, the cap is reached, the amount is too large), so
      // they are shown as they are rather than flattened into one message.
      setError(
        e instanceof CourierError && e.message && e.message !== e.code
          ? e.message
          : "That did not go through. Nothing left your balance. Try again.",
      );
    } finally {
      setSending(false);
    }
  }, [tab, valid, sending, numeric, expiresInHours]);

  /* The pad is the primary way in, but this also runs on a desktop, so the
     hardware keyboard has to reach the amount even when the focus is sitting
     on a pad key rather than in the field. Keystrokes aimed at a real input
     are left alone — that field cleans its own value. */
  useEffect(() => {
    if (created) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      // the pitch sheet is up: the keyboard belongs to it
      if (document.querySelector(".scrim")) return;

      const tag = (e.target as HTMLElement | null)?.tagName;
      const inField = tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA";

      let key: PadKey | null = null;
      if (/^[0-9]$/.test(e.key)) key = e.key as PadKey;
      else if (e.key === "." || e.key === ",") key = ".";
      else if (e.key === "Backspace") key = "back";

      if (key) {
        if (inField) return;
        e.preventDefault();
        onPad(key);
        return;
      }

      // Enter on a focused control is that control's business, not ours
      if (e.key === "Enter" && !inField && tag !== "BUTTON" && tag !== "A") {
        void onSend();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [created, onPad, onSend]);

  function reset() {
    setCreated(null);
    setAmount("");
    setError(null);
  }

  const shareText = created
    ? `I sent you ${moneyShort(createdAmount)}. Open this: ${created.claimUrl}\n\nPasscode: ${created.passphrase}`
    : "";

  return (
    <>
      <PitchModal onDismiss={() => setPitchRead(true)} />

      <div className="shell">
        {/* ── the mark, top centre ─────────────────────────── */}
        <header className="brandbar">
          <Image
            className="mark mark-light"
            src="/courier-mark-4k.png"
            alt="Courier"
            width={3767}
            height={4096}
            sizes="48px"
            style={{ height: 48, width: "auto" }}
            priority
          />
          <Image
            className="mark mark-dark"
            src="/courier-mark-4k-white.png"
            alt="Courier"
            width={3767}
            height={4096}
            sizes="48px"
            style={{ height: 48, width: "auto" }}
            priority
          />
        </header>

        {/* ── one box ──────────────────────────────────────── */}
        <section className="card card-pad" aria-label="Send money">
          {created ? (
            /* ── the link is made ───────────────────────────── */
            <>
              <p className="eyebrow">Ready to send</p>
              <h1 className="title" style={{ marginTop: 6 }}>
                <span className="num">{money(createdAmount)}</span> is waiting
              </h1>
              <p className="sub">
                Send both lines to whoever you like. They need nothing else.
                This is Stellar testnet, so the XLM is test money. The
                transaction is real.
              </p>

              <div className="stack" style={{ marginTop: 20 }}>
                <CopyRow
                  label="Link"
                  value={created.claimUrl}
                  /* The real link now carries half the key after the #, which
                     is 43 characters of base64 nobody needs to look at. Copy
                     takes the whole thing; the row shows the shape of it. */
                  display={`…/claim/${shortId(created.balanceId, 8, 6)}#…`}
                  onCopied={() => say("Link copied")}
                />
                <CopyRow
                  label="Passphrase"
                  variant="passphrase"
                  value={created.passphrase}
                  onCopied={() => say("Passphrase copied")}
                />
              </div>

              <p
                className="hint"
                style={{
                  marginTop: 14,
                  display: "flex",
                  gap: 8,
                  alignItems: "flex-start",
                }}
              >
                <span style={{ marginTop: 1, flex: "none" }}>
                  <Lock size={15} />
                </span>
                The passphrase is not part of the link, so a link on its own is
                not enough to take the money.
              </p>

              <p className="hint" style={{ marginTop: 10 }}>
                <a
                  href={explorerTx(created.txHash)}
                  target="_blank"
                  rel="noreferrer noopener"
                  style={{ textDecoration: "underline", textUnderlineOffset: 3 }}
                >
                  The transaction that locked it
                </a>
              </p>

              <hr className="perf" />

              <div className="stack">
                <button
                  className="btn btn-primary"
                  onClick={async () => {
                    const ok = await copyText(shareText);
                    say(ok ? "Copied, ready to paste" : "Copy failed");
                  }}
                >
                  Copy link and passphrase
                </button>
                <button
                  className="btn-link"
                  style={{ margin: "4px auto 0" }}
                  onClick={reset}
                >
                  Send another
                </button>
              </div>
            </>
          ) : (
            /* ── compose ────────────────────────────────────── */
            <>
              {/* tabs, top left of the box */}
              <div className="tabs" role="tablist" aria-label="How to send">
                {TABS.map((t) => (
                  <button
                    key={t.id}
                    id={`tab-${t.id}`}
                    className="tab"
                    role="tab"
                    type="button"
                    aria-selected={tab === t.id}
                    aria-controls={`panel-${t.id}`}
                    onClick={() => {
                      setTab(t.id);
                      setError(null);
                    }}
                  >
                    {t.label}
                  </button>
                ))}
                {tab === "x" ? (
                  <span className="tab-note">Coming soon</span>
                ) : null}
              </div>

              {tab === "link" ? (
                <div id="panel-link" role="tabpanel" aria-labelledby="tab-link">
                  <p className="hint center">
                    A link anyone can open. No wallet, no app, no account.
                  </p>
                </div>
              ) : (
                <div id="panel-x" role="tabpanel" aria-labelledby="tab-x">
                  <label className="label" htmlFor="handle">
                    Send to an X handle
                  </label>
                  <div className="handle-field">
                    <span className="handle-sigil" aria-hidden="true">
                      @
                    </span>
                    <input
                      id="handle"
                      className="handle-input"
                      value={handle}
                      onChange={(e) =>
                        setHandle(e.target.value.replace(/[^A-Za-z0-9_]/g, ""))
                      }
                      placeholder="handle"
                      autoComplete="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      maxLength={15}
                    />
                  </div>
                  <p className="hint" style={{ marginTop: 10 }}>
                    We post the link to them and they claim it in one tap.
                    Not switched on yet.
                  </p>
                </div>
              )}

              {/* amount — XLM, not dollars: this build settles in native XLM
                  on Stellar testnet, and the sigil has to say so. */}
              <div className="amount-field" data-filled={amount.length > 0}>
                <input
                  className="amount-input"
                  /* "none" keeps the hardware keyboard working while leaving
                     the phone's own keypad out of the way: on a touch device
                     the on-screen pad below is the way in. */
                  inputMode="none"
                  autoComplete="off"
                  value={amount}
                  onChange={(e) => onAmountChange(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") onSend();
                  }}
                  placeholder="0"
                  aria-label="Amount to send, in testnet XLM"
                  style={{ width: inputWidth }}
                />
                <span className="amount-sizer" ref={sizerRef} aria-hidden="true">
                  {amount || "0"}
                </span>
                <span className="amount-currency" aria-hidden="true">
                  XLM
                </span>
              </div>

              <div className="chips" style={{ marginTop: 10 }}>
                {QUICK.map((q) => (
                  <button
                    key={q}
                    type="button"
                    className="chip"
                    aria-pressed={amount === String(q)}
                    onClick={() => onAmountChange(String(q))}
                  >
                    {q}
                  </button>
                ))}
              </div>

              {/* The two quiet settings sit above the pad, not below it: the
                  pad is the last thing between the amount and the action, so
                  nothing comes between pressing keys and pressing send. */}
              <div className="options">
                <label htmlFor="from">From</label>
                <input
                  id="from"
                  className="inline-input"
                  value={sender}
                  onChange={(e) => onSenderChange(e.target.value)}
                  placeholder="your name"
                />
                <span className="options-sep" aria-hidden="true">
                  |
                </span>
                <label htmlFor="expiry">Returns in</label>
                <select
                  id="expiry"
                  className="inline-select"
                  value={expiresInHours}
                  onChange={(e) => setExpiresInHours(Number(e.target.value))}
                >
                  {EXPIRY.map((e) => (
                    <option key={e.hours} value={e.hours}>
                      {e.label}
                    </option>
                  ))}
                </select>
              </div>

              <Numpad onKey={onPad} empty={amount.length === 0} />

              {error ? <p className="field-error">{error}</p> : null}

              <button
                className="btn btn-primary"
                style={{ marginTop: 18 }}
                disabled={tab !== "link" || !valid || sending}
                onClick={onSend}
              >
                {sending ? (
                  <>
                    <span className="spinner" />
                    Making the link
                  </>
                ) : (
                  <>Get started</>
                )}
              </button>
            </>
          )}
        </section>

        {/* ── the pitch, standing link under the box ───────── */}
        <div className={`pitchlink${pitchRead ? " pitchlink-hot" : ""}`}>
          {/* TODO: PITCH_HREF should point at the hosted deck. */}
          <a href={PITCH_HREF}>
            {pitchRead ? "Read the Courier pitch" : "The Courier pitch"}
            <Arrow size={14} />
          </a>
        </div>
      </div>

      {toast ? (
        <div className="toast" role="status">
          {toast}
        </div>
      ) : null}
    </>
  );
}
