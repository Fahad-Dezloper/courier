"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import CopyRow from "@/components/CopyRow";
import { Alert, Arrow, Envelope, Lock } from "@/components/icons";
import { buildClaimUrl } from "@/lib/courier";
import { explorerTx, shortId } from "@/lib/format";

/**
 * /try — the faucet, and the QR target on the pitch deck.
 *
 * A stranger scans a code, lands here, and Courier sends them real money on
 * Stellar testnet through its own product: landing on this page creates a
 * fresh claimable balance out of Courier's float, and the two things a real
 * recipient would have been sent by a real sender — the link and the
 * passphrase — are handed over on screen. Pressing the button drops them into
 * `/claim/<id>`, the same screen a real recipient sees, with nothing
 * pre-filled but the link half.
 *
 * Every visitor needs their own claim: a claimable balance can be claimed
 * exactly once, so a single link printed on a slide would work for exactly one
 * person at the venue.
 *
 * A reload reuses the claim already issued to this tab rather than minting a
 * second one, because the per-visitor cap is small and a refresh is not a new
 * visitor.
 */

const STASH_KEY = "courier.faucet.v1";

type Faucet = {
  balanceId: string;
  linkKey: string;
  passphrase: string;
  amount: string;
  expiresAt: string;
  txHash: string;
};

type Info = {
  amount: string;
  expiresInHours: number;
  perIpPerDay: number;
  globalPerDay: number;
  usedByYouToday: number;
  usedTodayHere: number;
  ready: boolean;
  message: string | null;
};

type View =
  | { kind: "working" }
  | { kind: "ready"; claim: Faucet }
  | { kind: "refused"; code: string; message: string };

function stash(claim: Faucet): void {
  try {
    window.sessionStorage.setItem(STASH_KEY, JSON.stringify(claim));
  } catch {
    /* private mode: the claim still works, a reload just mints another */
  }
}

function unstash(): Faucet | null {
  try {
    const raw = window.sessionStorage.getItem(STASH_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as Faucet;
    return value?.balanceId && value?.linkKey ? value : null;
  } catch {
    return null;
  }
}

export default function TryPage() {
  const [view, setView] = useState<View>({ kind: "working" });
  const [info, setInfo] = useState<Info | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const started = useRef(false);

  const say = useCallback((message: string) => {
    setToast(message);
    window.setTimeout(() => setToast(null), 1800);
  }, []);

  useEffect(() => {
    // React runs effects twice in development. Minting money twice because of
    // a development-mode nicety would be a poor joke, so the ref guard stands.
    //
    // There is deliberately no `live` flag and no cleanup here: under the
    // double-invoke the first pass owns the request and the second returns
    // immediately, so a cleanup that cancelled the first pass's state updates
    // would leave the page spinning forever. It did, for one commit.
    if (started.current) return;
    started.current = true;

    (async () => {
      try {
        const res = await fetch("/api/faucet", { cache: "no-store" });
        if (res.ok) setInfo((await res.json()) as Info);
      } catch {
        /* the figures are decoration; the POST below is the real check */
      }

      const already = unstash();
      if (already) {
        // Still on the ledger? If someone already claimed it, mint a new one.
        try {
          const res = await fetch(`/api/claims/${already.balanceId}`, {
            cache: "no-store",
          });
          const status = (await res.json()) as { state?: string };
          if (status.state === "pending") {
            setView({ kind: "ready", claim: already });
            return;
          }
        } catch {
          /* fall through and mint */
        }
      }

      try {
        const res = await fetch("/api/faucet", { method: "POST" });
        const payload = (await res.json()) as Faucet & {
          error?: string;
          message?: string;
        };
        if (!res.ok) {
          setView({
            kind: "refused",
            code: payload.error ?? "network",
            message:
              payload.message ??
              "The faucet could not hand anything out just now.",
          });
          return;
        }
        stash(payload);
        setView({ kind: "ready", claim: payload });
      } catch {
        // Offline, DNS, a dropped connection. Never a reason to imply a claim
        // exists somewhere that this page cannot show.
        setView({
          kind: "refused",
          code: "network",
          message:
            "Courier could not be reached. Nothing was created, so try again in a moment.",
        });
      }
    })();
  }, []);

  const amount = view.kind === "ready" ? view.claim.amount : (info?.amount ?? "3");

  return (
    <div className="shell">
      <header className="topbar">
        <span style={{ color: "var(--stamp)", display: "grid" }}>
          <Envelope size={21} />
        </span>
        <span className="wordmark">Courier</span>
        <span className="badge" style={{ marginLeft: "auto" }}>
          Stellar testnet
        </span>
      </header>

      <section className="card card-pad">
        <p className="eyebrow">Try it on yourself</p>

        {/* The headline must not promise money the faucet just refused. */}
        {view.kind === "refused" ? (
          <>
            <h1 className="title" style={{ marginTop: 6 }}>
              Nothing to hand out right now
            </h1>
            <p className="sub">{view.message}</p>
          </>
        ) : (
          <>
            <h1 className="title" style={{ marginTop: 6 }}>
              Courier is sending <span className="num">{amount} XLM</span> to you
            </h1>
            <p className="sub">
              Not a demo of a payment. A real claimable balance, created on
              Stellar testnet a second ago, addressed to a key that does not
              exist yet. Collect it and the ledger will open an account for you.
            </p>
          </>
        )}

        <div
          className="hint"
          style={{
            marginTop: 16,
            display: "flex",
            gap: 8,
            alignItems: "flex-start",
          }}
        >
          <span style={{ marginTop: 1, flex: "none", color: "var(--stamp)" }}>
            <Alert size={15} />
          </span>
          <span>
            <strong>This is test money.</strong> Stellar testnet XLM has no
            value and cannot be spent anywhere. The transactions, the accounts
            and the mechanism are genuine; only the currency is play.
          </span>
        </div>

        <hr className="perf" />

        {view.kind === "working" ? (
          <div className="center">
            <p className="hint" style={{ display: "flex", gap: 8, justifyContent: "center" }}>
              <span className="spinner" />
              Locking the money on the ledger
            </p>
          </div>
        ) : null}

        {view.kind === "refused" ? (
          <>
            <p className="hint">
              {view.code === "rate_limited"
                ? "The faucet is capped per visitor and per day, because it spends out of one funded account and an open tap empties in an afternoon."
                : "Nothing was created and nothing was charged."}
            </p>
            <Link className="btn btn-quiet" style={{ marginTop: 18 }} href="/">
              Send something instead
              <Arrow size={15} />
            </Link>
          </>
        ) : null}

        {view.kind === "ready" ? (
          <>
            <p className="eyebrow">
              What a sender would have messaged you
            </p>
            <div className="stack" style={{ marginTop: 14 }}>
              <CopyRow
                label="Link"
                value={buildClaimUrl(
                  view.claim.balanceId,
                  view.claim.linkKey,
                  "Courier",
                )}
                display={`…/claim/${shortId(view.claim.balanceId, 8, 6)}#…`}
                onCopied={() => say("Link copied")}
              />
              <CopyRow
                label="Passphrase"
                variant="passphrase"
                value={view.claim.passphrase}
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
              {/* One span, not loose text plus an inline element: the parent is
                  a flex row, so a bare <code> would become its own column. */}
              <span>
                Two halves, on purpose. The link carries one half of the key
                after the <code>#</code>, which never reaches a server. The
                passphrase is the other half. Neither one alone can collect
                this.
              </span>
            </p>

            <a
              className="btn btn-primary"
              style={{ marginTop: 18 }}
              href={buildClaimUrl(
                view.claim.balanceId,
                view.claim.linkKey,
                "Courier",
              )}
            >
              Open the link
            </a>
            <p className="hint center" style={{ marginTop: 10 }}>
              You will be asked for the passphrase, exactly as a real recipient
              is. Copy it first.
            </p>

            <details style={{ marginTop: 18, textAlign: "left" }}>
              <summary className="eyebrow" style={{ cursor: "pointer" }}>
                Proof, for the sceptical
              </summary>
              <p className="hint" style={{ marginTop: 10 }}>
                The transaction that locked your {view.claim.amount} XLM is
                already on testnet. It is claimable until{" "}
                {new Date(view.claim.expiresAt).toLocaleString(undefined, {
                  dateStyle: "medium",
                  timeStyle: "short",
                })}
                , after which Courier takes it back.
              </p>
              <a
                className="btn btn-quiet btn-sm"
                style={{ marginTop: 10 }}
                href={explorerTx(view.claim.txHash)}
                target="_blank"
                rel="noreferrer noopener"
              >
                See it on stellar.expert
                <Arrow size={14} />
              </a>
            </details>
          </>
        ) : null}
      </section>

      {info ? (
        <p className="hint center" style={{ marginTop: 16 }}>
          {info.perIpPerDay} per visitor and {info.globalPerDay} per day in
          total, then the tap closes.
        </p>
      ) : null}

      <p className="hint center" style={{ marginTop: 10 }}>
        <Link href="/" style={{ textDecoration: "underline", textUnderlineOffset: 3 }}>
          Send money with Courier
        </Link>
      </p>

      {toast ? (
        <div className="toast" role="status">
          {toast}
        </div>
      ) : null}
    </div>
  );
}
