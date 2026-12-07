"use client";

import { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { Alert, Arrow, Check, Envelope, Lock } from "@/components/icons";
import {
  CourierError,
  claimFunds,
  getClaimStatus,
  type ClaimFundsResult,
  type GetClaimStatusResult,
} from "@/lib/courier";
import { explorerAccount, explorerTx, money, relative } from "@/lib/format";

type Screen =
  | { kind: "loading" }
  | { kind: "offer"; status: GetClaimStatusResult }
  | { kind: "done"; status: GetClaimStatusResult; result: ClaimFundsResult }
  | { kind: "taken"; status: GetClaimStatusResult }
  | { kind: "returned"; status: GetClaimStatusResult }
  | { kind: "expired"; status: GetClaimStatusResult }
  | { kind: "missing" }
  | { kind: "unreachable" };

function who(label: string): string {
  return label.trim() || "Someone";
}

export default function ClaimPage() {
  const params = useParams<{ id: string }>();
  const balanceId = Array.isArray(params.id) ? params.id[0] : params.id;

  const [screen, setScreen] = useState<Screen>({ kind: "loading" });
  const [passphrase, setPassphrase] = useState("");
  const [claiming, setClaiming] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!balanceId) return;
    setScreen({ kind: "loading" });
    try {
      const status = await getClaimStatus({ balanceId });
      if (status.state === "missing") {
        setScreen({ kind: "missing" });
      } else if (status.state === "claimed") {
        setScreen({ kind: "taken", status });
      } else if (status.state === "reclaimed") {
        setScreen({ kind: "returned", status });
      } else if (Date.parse(status.expiresAt) <= Date.now()) {
        setScreen({ kind: "expired", status });
      } else {
        setScreen({ kind: "offer", status });
      }
    } catch {
      setScreen({ kind: "unreachable" });
    }
  }, [balanceId]);

  useEffect(() => {
    load();
  }, [load]);

  async function onClaim() {
    if (screen.kind !== "offer" || claiming) return;
    if (!passphrase.trim()) {
      setProblem("Type the passphrase that came with the link.");
      return;
    }
    setClaiming(true);
    setProblem(null);
    try {
      const result = await claimFunds({ balanceId, passphrase });
      setScreen({ kind: "done", status: screen.status, result });
    } catch (e) {
      const code = e instanceof CourierError ? e.code : "network";
      if (code === "bad_passphrase") {
        setProblem(
          "That passphrase does not match. Check the message it came in. It is four short words, joined by hyphens.",
        );
      } else if (code === "already_claimed") {
        setScreen({ kind: "taken", status: screen.status });
      } else if (code === "already_reclaimed") {
        setScreen({ kind: "returned", status: screen.status });
      } else if (code === "expired") {
        setScreen({ kind: "expired", status: screen.status });
      } else if (code === "not_found") {
        setScreen({ kind: "missing" });
      } else {
        // insufficient_funds, rate_limited and the rest arrive with a sentence
        // the engine wrote for a stranger; it beats a house message.
        setProblem(
          e instanceof CourierError && e.message && e.message !== e.code
            ? e.message
            : "We could not finish that just now. Nothing was taken. Please try again.",
        );
      }
    } finally {
      setClaiming(false);
    }
  }

  return (
    <div className="shell">
      <header className="topbar">
        <span style={{ color: "var(--stamp)", display: "grid" }}>
          <Envelope size={21} />
        </span>
        <span className="wordmark">Courier</span>
        {/* A recipient is owed the truth about which network this is before
            they decide the money is theirs. */}
        <span className="badge" style={{ marginLeft: "auto" }}>
          Stellar testnet
        </span>
      </header>

      {screen.kind === "loading" ? <Loading /> : null}

      {screen.kind === "offer" ? (
        <section className="envelope">
          <div className="envelope-flap" />
          <div className="envelope-body center">
            <p className="eyebrow">{who(screen.status.senderLabel)} sent you</p>
            <div className="amount-huge num" style={{ margin: "10px 0 2px" }}>
              {money(screen.status.amount)}
            </div>
            <p className="sub" style={{ marginTop: 0 }}>
              Stellar testnet XLM, yours to keep
            </p>

            <div style={{ marginTop: 26, textAlign: "left" }}>
              <label className="label" htmlFor="pass">
                Passphrase from {who(screen.status.senderLabel)}
              </label>
              <input
                id="pass"
                className={`input input-code${problem ? " input-error" : ""}`}
                value={passphrase}
                onChange={(e) => {
                  setPassphrase(e.target.value);
                  setProblem(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") onClaim();
                }}
                placeholder="four short words"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                aria-invalid={Boolean(problem)}
                aria-describedby={problem ? "pass-problem" : undefined}
              />
              {problem ? (
                <p className="field-error" id="pass-problem" role="alert">
                  {problem}
                </p>
              ) : null}
            </div>

            <button
              className="btn btn-go"
              style={{ marginTop: 16 }}
              onClick={onClaim}
              disabled={claiming}
            >
              {claiming ? (
                <>
                  <span className="spinner" />
                  Collecting
                </>
              ) : (
                <>Collect {money(screen.status.amount)}</>
              )}
            </button>

            <p className="hint" style={{ marginTop: 16 }}>
              Nothing to install and nothing to sign up for. This link is held
              for you until {new Date(screen.status.expiresAt).toLocaleString(
                undefined,
                { dateStyle: "medium", timeStyle: "short" },
              )}
              .
            </p>
          </div>
        </section>
      ) : null}

      {screen.kind === "done" ? (
        <section className="card card-pad center" aria-live="polite">
          <div className="seal">
            <Check size={30} />
          </div>
          <h1 className="title">It is yours</h1>
          <div
            className="amount-big num"
            style={{ margin: "14px 0 4px", color: "var(--delivered)" }}
          >
            {money(screen.result.amount)}
          </div>
          <p className="sub" style={{ marginTop: 0 }}>
            {who(screen.status.senderLabel)} sent it, and it is now held under
            this link for you alone.
          </p>

          <hr className="perf" />

          <div style={{ textAlign: "left" }}>
            <p className="eyebrow">What just happened</p>
            <ul
              className="hint"
              style={{ margin: "10px 0 0", paddingLeft: 18, lineHeight: 1.6 }}
            >
              <li>
                A Stellar account was created for you, in the same transaction
                that paid you. You had nothing before it, not even the fee.
              </li>
              <li>
                Courier covered the account&rsquo;s reserve and the fee. You
                were never asked for either.
              </li>
              <li>
                This is <strong>Stellar testnet</strong>, so the XLM is test
                money with no value. The account, the transaction and the
                mechanism are real.
              </li>
            </ul>
          </div>

          <a
            className="btn btn-quiet"
            style={{ marginTop: 20 }}
            href={explorerTx(screen.result.txHash)}
            target="_blank"
            rel="noreferrer noopener"
          >
            View the transaction
            <Arrow size={15} />
          </a>

          <details style={{ marginTop: 14, textAlign: "left" }}>
            <summary className="eyebrow" style={{ cursor: "pointer" }}>
              Technical details
            </summary>
            <p className="hint" style={{ marginTop: 10 }}>
              Your new account, which did not exist on the ledger before you
              pressed the button:
            </p>
            <p className="hint mono" style={{ marginTop: 6, wordBreak: "break-all" }}>
              <a
                href={explorerAccount(screen.result.recipientPublicKey)}
                target="_blank"
                rel="noreferrer noopener"
                style={{ textDecoration: "underline", textUnderlineOffset: 3 }}
              >
                {screen.result.recipientPublicKey}
              </a>
            </p>
            <p className="hint" style={{ marginTop: 8 }}>
              Its key is derived from this link and your passphrase together,
              so nobody holding only one of them can reach it.
            </p>
          </details>
        </section>
      ) : null}

      {screen.kind === "taken" ? (
        <Outcome
          tone="delivered"
          title="Already collected"
          body={`This ${money(screen.status.amount)} has already been picked up. If that was not you, ask ${who(screen.status.senderLabel)} to check.`}
        />
      ) : null}

      {screen.kind === "expired" ? (
        <Outcome
          tone="stamp"
          title="This link has expired"
          body={`Nobody collected it, so the ${money(screen.status.amount)} is going back to ${who(screen.status.senderLabel)}. Ask them to send a fresh link.`}
          note={`Expired ${relative(screen.status.expiresAt)}.`}
        />
      ) : null}

      {screen.kind === "returned" ? (
        <Outcome
          tone="stamp"
          title="This one went back"
          body={`The ${money(screen.status.amount)} was returned to ${who(screen.status.senderLabel)} because the link was not used in time. Ask them to send a fresh link.`}
        />
      ) : null}

      {screen.kind === "missing" ? (
        <Outcome
          tone="stamp"
          title="This link does not lead anywhere"
          body="It may have been typed out by hand, cut short when it was forwarded, or already cleared. Ask the person who sent it for the full link."
        />
      ) : null}

      {screen.kind === "unreachable" ? (
        <Outcome
          tone="stamp"
          title="We cannot read this link right now"
          body="The connection did not come back. Nothing has changed, so try again in a moment."
          action={{ label: "Try again", onClick: load }}
        />
      ) : null}

      {screen.kind !== "loading" && screen.kind !== "offer" ? (
        <p className="hint center" style={{ marginTop: 20 }}>
          <Link href="/" style={{ textDecoration: "underline", textUnderlineOffset: 3 }}>
            Send money with Courier
          </Link>
        </p>
      ) : null}

      {screen.kind === "offer" ? (
        <p
          className="hint center"
          style={{
            marginTop: 18,
            display: "flex",
            gap: 7,
            justifyContent: "center",
          }}
        >
          <span style={{ marginTop: 1, flex: "none" }}>
            <Lock size={14} />
          </span>
          Only someone with the passphrase can collect this.
        </p>
      ) : null}
    </div>
  );
}

function Loading() {
  return (
    <section className="envelope" aria-busy="true" aria-label="Opening the link">
      <div className="envelope-flap" />
      <div className="envelope-body center">
        <div
          className="skeleton"
          style={{ height: 13, width: 120, margin: "4px auto 18px" }}
        />
        <div
          className="skeleton"
          style={{ height: 50, width: 190, margin: "0 auto 14px" }}
        />
        <div
          className="skeleton"
          style={{ height: 13, width: 150, margin: "0 auto 30px" }}
        />
        <div className="skeleton" style={{ height: 52, width: "100%" }} />
      </div>
    </section>
  );
}

function Outcome({
  tone,
  title,
  body,
  note,
  action,
}: {
  tone: "stamp" | "delivered";
  title: string;
  body: string;
  note?: string;
  action?: { label: string; onClick: () => void };
}) {
  return (
    <section className="card card-pad center">
      <div
        className="seal"
        style={
          tone === "stamp"
            ? { background: "var(--stamp-soft)", color: "var(--stamp)" }
            : undefined
        }
      >
        {tone === "stamp" ? <Alert size={27} /> : <Check size={30} />}
      </div>
      <h1 className="title">{title}</h1>
      <p className="sub" style={{ maxWidth: 330, margin: "10px auto 0" }}>
        {body}
      </p>
      {note ? (
        <p className="hint" style={{ marginTop: 10 }}>
          {note}
        </p>
      ) : null}
      {action ? (
        <button
          className="btn btn-quiet"
          style={{ marginTop: 20 }}
          onClick={action.onClick}
        >
          {action.label}
        </button>
      ) : null}
    </section>
  );
}
