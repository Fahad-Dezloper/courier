"use client";

import { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import Image from "next/image";
import Link from "next/link";
import Countdown from "@/components/Countdown";
import CopyRow from "@/components/CopyRow";
import { Alert, Check } from "@/components/icons";
import {
  CourierError,
  claimFunds,
  claimWithX,
  getClaimStatus,
  xLoginUrl,
  xMe,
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

/** What `?x=…` on the way back from X means, in a sentence. `ok` says nothing:
 *  the proof of a successful sign-in is the handle appearing on the button. */
const X_NOTE: Record<string, string> = {
  failed: "X did not confirm that sign-in. Nothing was moved — try again.",
  cancelled: "You left X without finishing. The money is still here.",
  unavailable: "Signing in with X is not switched on for this deployment.",
};

export default function ClaimPage() {
  const params = useParams<{ id: string }>();
  const balanceId = Array.isArray(params.id) ? params.id[0] : params.id;

  const [screen, setScreen] = useState<Screen>({ kind: "loading" });
  const [passphrase, setPassphrase] = useState("");
  const [claiming, setClaiming] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  /** The handle this browser has proved on X, if any. Undefined while the
   *  question is still out, so the screen can wait rather than flash a
   *  "sign in" button at somebody who already has. */
  const [xUser, setXUser] = useState<string | null | undefined>(undefined);
  const [xNote, setXNote] = useState<string | null>(null);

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

  /* Coming back from X. The result rides in the query string because the trip
     is a redirect and there is nowhere else to put it; it is read once and
     then wiped out of the URL, so a refresh does not replay a stale failure. */
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const outcome = params.get("x");
    if (!outcome) return;
    setXNote(X_NOTE[outcome] ?? null);
    params.delete("x");
    const query = params.toString();
    window.history.replaceState(
      null,
      "",
      window.location.pathname + (query ? `?${query}` : "") + window.location.hash,
    );
  }, []);

  /* Who this browser is on X. Asked only when the claim is addressed to a
     handle: a link claim has no use for it, and a question nobody needs
     answered is a request nobody should pay for. */
  useEffect(() => {
    if (screen.kind !== "offer" || !screen.status.handle) return;
    let live = true;
    void xMe().then((me) => {
      if (live) setXUser(me.username);
    });
    return () => {
      live = false;
    };
  }, [screen]);

  const onCollectWithX = useCallback(async () => {
    if (screen.kind !== "offer" || claiming) return;
    setClaiming(true);
    setProblem(null);
    setXNote(null);
    try {
      const result = await claimWithX(balanceId);
      setScreen({ kind: "done", status: screen.status, result });
    } catch (e) {
      const code = e instanceof CourierError ? e.code : "network";
      if (code === "wrong_handle") {
        setProblem("This money is addressed to a different X account.");
      } else if (code === "x_sign_in_failed") {
        // The fifteen-minute session ran out while the page sat open.
        setXUser(null);
        setProblem("That sign-in has expired. Sign in with X again.");
      } else if (code === "already_claimed") {
        setScreen({ kind: "taken", status: screen.status });
      } else if (code === "already_reclaimed") {
        setScreen({ kind: "returned", status: screen.status });
      } else if (code === "not_found") {
        setScreen({ kind: "missing" });
      } else {
        setProblem(
          e instanceof CourierError && e.message && e.message !== e.code
            ? e.message
            : "We could not finish that just now. Nothing was taken. Please try again.",
        );
      }
    } finally {
      setClaiming(false);
    }
  }, [screen, claiming, balanceId]);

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
    <div className="shell shell-centred">
      {/* The real mark, not the envelope glyph that used to stand in for it,
          and centred: this page is one card and a name above it. The network
          badge has gone from here because the line under the amount carries
          the network when there is one to name, and saying it twice on a page
          with four lines on it is a quarter of the page. */}
      <header className="topbar topbar-centred">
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
      </header>

      {screen.kind === "loading" ? <Loading /> : null}

      {/* The flap that used to sit on top of this card drew two diagonal lines
          in a grey band to suggest an envelope. Nobody read it as an envelope;
          it read as an empty box above the money. Gone. */}
      {screen.kind === "offer" ? (
        <section className="card card-pad center">
          <p className="eyebrow">{who(screen.status.senderLabel)} sent you</p>
          <div className="amount-huge num" style={{ margin: "10px 0 2px" }}>
            {money(screen.status.amount)}
          </div>
          {/* The network comes off the claim, not out of this file. Only the
              word "testnet" is conditional on knowing it: if the server says
              testnet, say so plainly, and on anything else say nothing about
              which network it is. That is the safe direction for an unknown.
              The reverse default is the bug this replaced, where a mainnet
              recipient was told their real money was testnet money and had
              every reason to bin the link. */}
          <p className="sub" style={{ marginTop: 0 }}>
            {screen.status.network === "testnet"
              ? "Stellar testnet XLM, yours to keep"
              : "XLM on Stellar, yours to keep"}
          </p>

          {screen.status.handle ? (
            /* ── addressed to an X handle ──────────────────────────────
               No passphrase, because there is none: the key is derived from
               the handle itself and only exists once X has said who this
               browser is. The button below is the whole authorisation. */
            <div style={{ marginTop: 20 }}>
              <p className="sub" style={{ marginTop: 0 }}>
                for @{screen.status.handle}
              </p>

              {xNote ? (
                <p className="hint center" style={{ marginTop: 10 }} role="status">
                  {xNote}
                </p>
              ) : null}

              {xUser === undefined ? (
                <button className="btn btn-go" style={{ marginTop: 16 }} disabled>
                  <span className="spinner" />
                  Checking
                </button>
              ) : xUser === null ? (
                <a
                  className="btn btn-go"
                  style={{ marginTop: 16 }}
                  href={xLoginUrl(`/claim/${balanceId}`)}
                >
                  Sign in with X to collect
                </a>
              ) : xUser === screen.status.handle ? (
                <button
                  className="btn btn-go"
                  style={{ marginTop: 16 }}
                  onClick={onCollectWithX}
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
              ) : (
                /* Signed in, but as somebody else. Not a failure and not an
                   error: the right next step is one tap away, and saying so
                   beats a red sentence about a mismatch. */
                <>
                  <p className="hint center" style={{ marginTop: 12 }}>
                    You are signed in as @{xUser}. This one is for @
                    {screen.status.handle}.
                  </p>
                  <a
                    className="btn"
                    style={{ marginTop: 12 }}
                    href={xLoginUrl(`/claim/${balanceId}`)}
                  >
                    Sign in as @{screen.status.handle}
                  </a>
                </>
              )}

              {problem ? (
                <p className="field-error center" role="alert">
                  {problem}
                </p>
              ) : null}
            </div>
          ) : (
          <>
          <div style={{ marginTop: 24 }}>
            <label className="label label-centred" htmlFor="pass">
              Passphrase
            </label>
            <input
              id="pass"
              className={`input input-code input-centred${problem ? " input-error" : ""}`}
              value={passphrase}
              onChange={(e) => {
                setPassphrase(e.target.value);
                setProblem(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") onClaim();
              }}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              aria-invalid={Boolean(problem)}
              aria-describedby={problem ? "pass-problem" : undefined}
            />
            {problem ? (
              <p className="field-error center" id="pass-problem" role="alert">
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
          </>
          )}

          {/* Was a date in a sentence, which tells you nothing you can feel.
              A clock that is visibly running does, and it turns amber under
              six hours and red under one. */}
          <div style={{ marginTop: 16 }}>
            <Countdown to={screen.status.expiresAt} />
          </div>
        </section>
      ) : null}

      {screen.kind === "done" ? (
        <section className="card card-pad center" aria-live="polite">
          <div className="seal seal-ok">
            <Check size={30} />
          </div>
          <h1 className="title">Claimed</h1>
          <div className="amount-big num" style={{ margin: "12px 0 4px" }}>
            {money(screen.result.amount)}
          </div>
          <p className="sub" style={{ marginTop: 0 }}>
            from {who(screen.status.senderLabel)}
          </p>

          {/* Both ledger links on one line as quiet dotted text, rather than
              a full-width button at the top and a second link at the bottom.
              Two lines of proof become one, and the card stops scrolling. */}
          <p className="linkpair">
            <a
              className="link-dotted"
              href={explorerTx(screen.result.txHash, screen.status.network)}
              target="_blank"
              rel="noreferrer noopener"
            >
              See the transaction
            </a>
            <span className="linkpair-dot" aria-hidden="true">
              &middot;
            </span>
            <a
              className="link-dotted"
              href={explorerAccount(
                screen.result.recipientPublicKey,
                screen.status.network,
              )}
              target="_blank"
              rel="noreferrer noopener"
            >
              See the account
            </a>
          </p>

          <hr className="perf" />

          {/* The two labels carry the explanation now. Spelling out that this
              is the recipient's own account and not a Courier balance took
              four lines to say what "Account key", handed over, says by
              existing. */}
          <div className="stack" style={{ textAlign: "left" }}>
            <CopyRow
              label="Account"
              value={screen.result.recipientPublicKey}
              display={`${screen.result.recipientPublicKey.slice(0, 10)}…${screen.result.recipientPublicKey.slice(-6)}`}
            />
            <CopyRow
              label="Account key"
              variant="passphrase"
              secret
              value={screen.result.recipientSecret}
            />
          </div>

          {/* Where the key came from, which is not the same sentence on both
              paths. A link claim's key is computed from the two halves the
              recipient holds, so Courier never had it. A handle claim's key
              was generated for this collection and handed over once — saying
              "computed from this link and your passphrase" there would name
              two things that do not exist on this path. */}
          <p className="hint" style={{ marginTop: 12 }}>
            {screen.status.handle
              ? "Courier made this key for you, handed it over once and kept no copy. Save it now."
              : "Courier does not store it. It is computed from this link and your passphrase."}
          </p>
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

    </div>
  );
}

function Loading() {
  return (
    <section className="card" aria-busy="true" aria-label="Opening the link">
      <div className="card-pad center">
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
