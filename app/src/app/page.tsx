"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import FirstRunModal from "@/components/FirstRunModal";
import CopyRow from "@/components/CopyRow";
import { Arrow, Clock, Envelope, Lock, Undo } from "@/components/icons";
import {
  CourierError,
  DEMO,
  createClaim,
  getSenderLabel,
  listSentLinks,
  mock,
  reclaim,
  setSenderLabel,
  type CreateClaimResult,
  type SentLink,
} from "@/lib/courier";
import { copyText, money, moneyShort, relative, shortId } from "@/lib/format";

const QUICK = [5, 10, 25, 100];

const EXPIRY = [
  { hours: 24, label: "24 hours" },
  { hours: 72, label: "3 days" },
  { hours: 168, label: "7 days" },
];

const STATUS_LABEL: Record<SentLink["status"], string> = {
  waiting: "Waiting",
  claimed: "Claimed",
  returned: "Returned",
  expired: "Expired",
};

const STATUS_CLASS: Record<SentLink["status"], string> = {
  waiting: "badge badge-waiting",
  claimed: "badge badge-claimed",
  returned: "badge",
  expired: "badge badge-returned",
};

export default function SendPage() {
  const [amount, setAmount] = useState("");
  const [expiresInHours, setExpiresInHours] = useState(72);
  const [sender, setSender] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreateClaimResult | null>(null);
  const [createdAmount, setCreatedAmount] = useState(0);
  const [links, setLinks] = useState<SentLink[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const toastTimer = useRef<number | null>(null);

  const say = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 1900);
  }, []);

  const refresh = useCallback(() => setLinks(listSentLinks()), []);

  useEffect(() => {
    setSender(getSenderLabel());
    setOffline(Boolean(mock.isForcingError()));
    refresh();
    const t = window.setInterval(refresh, 20_000);
    return () => window.clearInterval(t);
  }, [refresh]);

  const numeric = useMemo(() => Number.parseFloat(amount), [amount]);
  const valid = Number.isFinite(numeric) && numeric > 0;

  function onAmountChange(raw: string) {
    // digits and at most one dot, at most two decimals
    const cleaned = raw
      .replace(/[^\d.]/g, "")
      .replace(/(\..*)\./g, "$1")
      .replace(/^(\d*\.\d{2}).+$/, "$1");
    setAmount(cleaned);
    setError(null);
  }

  function onSenderChange(value: string) {
    setSender(value);
    setSenderLabel(value);
  }

  async function onSend() {
    if (!valid || sending) return;
    setSending(true);
    setError(null);
    try {
      const result = await createClaim({ amount: numeric, expiresInHours });
      setCreated(result);
      setCreatedAmount(numeric);
      refresh();
    } catch (e) {
      setError(
        e instanceof CourierError
          ? "That did not go through. Nothing left your balance. Try again."
          : "Something went wrong. Nothing left your balance.",
      );
    } finally {
      setSending(false);
    }
  }

  async function onReclaim(balanceId: string) {
    setBusyId(balanceId);
    try {
      await reclaim({ balanceId });
      refresh();
      say("Returned to you");
    } catch (e) {
      const code = e instanceof CourierError ? e.code : "network";
      say(
        code === "already_claimed"
          ? "Already claimed"
          : code === "not_expired_yet"
            ? "Not expired yet"
            : "Could not return it",
      );
      refresh();
    } finally {
      setBusyId(null);
    }
  }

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
      <FirstRunModal />

      <div className="shell">
        <header className="topbar">
          <span style={{ color: "var(--stamp)", display: "grid" }}>
            <Envelope size={21} />
          </span>
          <span className="wordmark">Courier</span>
          <span className="topbar-note">send money by link</span>
        </header>

        {created ? (
          /* ── the link is made ─────────────────────────────── */
          <section className="envelope" aria-label="Your link is ready">
            <div className="envelope-flap" />
            <div className="envelope-body">
              <p className="eyebrow">Ready to send</p>
              <h1 className="title" style={{ marginTop: 6 }}>
                <span className="num">{money(createdAmount)}</span> is waiting
              </h1>
              <p className="sub">
                Send both lines to whoever you like. They need nothing else.
              </p>

              <div className="stack" style={{ marginTop: 20 }}>
                <CopyRow
                  label="Link"
                  value={created.claimUrl}
                  display={created.claimUrl.replace(
                    created.balanceId,
                    shortId(created.balanceId, 10, 6),
                  )}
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
                <span style={{ color: "var(--muted)", marginTop: 1, flex: "none" }}>
                  <Lock size={15} />
                </span>
                The passphrase is not part of the link, so a link on its own is
                not enough to take the money.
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
                <a
                  className="btn btn-quiet"
                  href={`https://wa.me/?text=${encodeURIComponent(shareText)}`}
                  target="_blank"
                  rel="noreferrer noopener"
                >
                  Open WhatsApp
                  <Arrow size={15} />
                </a>
                <button
                  className="btn-link"
                  style={{ margin: "4px auto 0" }}
                  onClick={reset}
                >
                  Send another
                </button>
              </div>

              <p className="hint center" style={{ marginTop: 16 }}>
                Unclaimed after {EXPIRY.find((e) => e.hours === expiresInHours)?.label}
                ? It comes back to you.
              </p>
            </div>
          </section>
        ) : (
          /* ── compose ──────────────────────────────────────── */
          <section className="envelope" aria-label="Send money">
            <div className="envelope-flap" />
            <div className="envelope-body">
              <label
                className="row"
                style={{ gap: 6, fontSize: 13, color: "var(--muted)" }}
              >
                From
                <input
                  value={sender}
                  onChange={(e) => onSenderChange(e.target.value)}
                  placeholder="your name"
                  aria-label="Your name, shown to whoever opens the link"
                  style={{
                    background: "transparent",
                    border: 0,
                    borderBottom: "1px dashed var(--line)",
                    outline: "none",
                    fontSize: 13,
                    fontWeight: 600,
                    color: "var(--ink)",
                    padding: "2px 0",
                    width: 150,
                  }}
                />
              </label>

              <div className="amount-field">
                <span className="amount-currency">$</span>
                <input
                  className="amount-input"
                  inputMode="decimal"
                  autoComplete="off"
                  value={amount}
                  onChange={(e) => onAmountChange(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") onSend();
                  }}
                  placeholder="0"
                  aria-label="Amount to send in US dollars"
                />
              </div>

              <div className="chips" style={{ marginTop: 6 }}>
                {QUICK.map((q) => (
                  <button
                    key={q}
                    className="chip"
                    aria-pressed={amount === String(q)}
                    onClick={() => onAmountChange(String(q))}
                  >
                    ${q}
                  </button>
                ))}
              </div>

              <div style={{ marginTop: 22 }}>
                <label className="label" htmlFor="expiry">
                  Comes back to you if unclaimed after
                </label>
                <select
                  id="expiry"
                  className="select"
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

              {error ? <p className="field-error">{error}</p> : null}

              <button
                className="btn btn-primary"
                style={{ marginTop: 18 }}
                disabled={!valid || sending}
                onClick={onSend}
              >
                {sending ? (
                  <>
                    <span className="spinner" />
                    Making the link
                  </>
                ) : (
                  <>Send{valid ? ` ${money(numeric)}` : ""}</>
                )}
              </button>

              <p className="hint center" style={{ marginTop: 14 }}>
                You get a link and a separate passphrase. Whoever opens the link
                needs no app and no account.
              </p>
            </div>
          </section>
        )}

        {/* ── the sender's list ──────────────────────────────── */}
        <section style={{ marginTop: 28 }}>
          <div className="row" style={{ marginBottom: 10 }}>
            <h2
              className="eyebrow"
              style={{ margin: 0, fontSize: 12, fontWeight: 700 }}
            >
              Links you have sent
            </h2>
            {links.length ? (
              <span className="topbar-note num">{links.length}</span>
            ) : null}
          </div>

          <div className="card">
            {links.length === 0 ? (
              <p className="empty">
                Nothing sent yet. Your links and their status will show up here.
              </p>
            ) : (
              <ul className="list">
                {links.map((l) => (
                  <li className="list-item" key={l.balanceId}>
                    <div className="list-main">
                      <div className="list-amount">{money(l.amount)}</div>
                      <div className="list-meta">
                        {l.status === "waiting" ? (
                          <>Expires {relative(l.expiresAt)}</>
                        ) : l.status === "expired" ? (
                          <>Expired {relative(l.expiresAt)}</>
                        ) : l.status === "claimed" ? (
                          <>Collected · {l.passphrase}</>
                        ) : (
                          <>Came back to you</>
                        )}
                      </div>
                    </div>

                    {l.status === "expired" ? (
                      <button
                        className="btn btn-quiet btn-sm"
                        disabled={busyId === l.balanceId}
                        onClick={() => onReclaim(l.balanceId)}
                      >
                        {busyId === l.balanceId ? (
                          <span className="spinner" />
                        ) : (
                          <Undo size={14} />
                        )}
                        Reclaim
                      </button>
                    ) : null}

                    <span className={STATUS_CLASS[l.status]}>
                      <span className="dot" />
                      {STATUS_LABEL[l.status]}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {links.some((l) => l.status === "waiting") ? (
            <p className="hint" style={{ marginTop: 10, display: "flex", gap: 7 }}>
              <span style={{ marginTop: 1, flex: "none" }}>
                <Clock size={14} />
              </span>
              A link you have sent can be reclaimed once it expires. Until then
              the money is reserved for whoever has the passphrase.
            </p>
          ) : null}
        </section>

        {/* ── mock controls: swapped out with courier.ts ─────── */}
        <details className="devbar">
          <summary>Demo controls</summary>
          <p className="hint" style={{ marginTop: 10 }}>
            The Stellar engine is mocked. Every claim-screen state has a link
            below. The passphrase for all of them is{" "}
            <span className="mono">{DEMO.passphrase}</span>.
          </p>
          <div className="devbar-links">
            <a href={`/claim/${DEMO.waiting}`}>Waiting</a>
            <a href={`/claim/${DEMO.claimed}`}>Already claimed</a>
            <a href={`/claim/${DEMO.expired}`}>Expired</a>
            <a href={`/claim/${DEMO.returned}`}>Returned</a>
            <a href={`/claim/${DEMO.missing}`}>Not found</a>
          </div>
          <div className="devbar-links">
            <button
              className="btn btn-quiet btn-sm"
              aria-pressed={offline}
              onClick={() => {
                const next = offline ? null : "network";
                mock.forceError(next);
                setOffline(Boolean(next));
                say(next ? "Every call will now fail" : "Calls work again");
              }}
            >
              {offline ? "Stop failing calls" : "Fail every call"}
            </button>
            <button
              className="btn btn-quiet btn-sm"
              onClick={() => {
                mock.addExpiredSentLink(30);
                refresh();
                say("Added an expired link");
              }}
            >
              Add expired link
            </button>
            <button
              className="btn btn-quiet btn-sm"
              onClick={() => {
                mock.reset();
                refresh();
                setCreated(null);
                say("Cleared");
              }}
            >
              Clear links
            </button>
          </div>
        </details>
      </div>

      {toast ? (
        <div className="toast" role="status">
          {toast}
        </div>
      ) : null}
    </>
  );
}
