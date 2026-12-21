"use client";

import { useCallback, useEffect, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import CopyRow from "@/components/CopyRow";
import { Check } from "@/components/icons";
import {
  CourierError,
  claimWithX,
  xInbox,
  xLoginUrl,
  xMe,
  xSignOut,
  type ClaimFundsResult,
  type XWaiting,
} from "@/lib/courier";
import { explorerAccount, explorerTx, money, relative, type Network } from "@/lib/format";

/**
 * /x — everything waiting for the handle this browser has proved.
 *
 * The claim screen handles one link that somebody was given. This handles the
 * other half of the idea: a person who was told "check Courier" and has no
 * link at all. There is no database behind it — the list is one Horizon query
 * for every outstanding claimable balance addressed to the key their handle
 * derives, so the ledger is the inbox.
 */

type Collected = { result: ClaimFundsResult };

export default function InboxPage() {
  const [username, setUsername] = useState<string | null | undefined>(undefined);
  const [configured, setConfigured] = useState(true);
  const [claims, setClaims] = useState<XWaiting[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [collected, setCollected] = useState<Record<string, Collected>>({});
  /** Which network the receipts below point at. It travels with the inbox
   *  answer rather than being compiled in, for the reason the rest of this
   *  product does it: a mainnet receipt linked to a testnet explorer reads as
   *  the money never having moved. */
  const [network, setNetwork] = useState<Network | null>(null);

  const load = useCallback(async () => {
    const me = await xMe();
    setConfigured(me.configured);
    setUsername(me.username);
    if (!me.username) return;
    try {
      const inbox = await xInbox();
      setClaims(inbox.claims);
      setNetwork(inbox.network);
    } catch (e) {
      setProblem(
        e instanceof CourierError && e.message && e.message !== e.code
          ? e.message
          : "We could not read your inbox just now.",
      );
      setClaims([]);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const collect = useCallback(
    async (balanceId: string) => {
      setBusy(balanceId);
      setProblem(null);
      try {
        const result = await claimWithX(balanceId);
        setCollected((c) => ({ ...c, [balanceId]: { result } }));
        setClaims((list) => (list ?? []).filter((c) => c.balanceId !== balanceId));
      } catch (e) {
        const code = e instanceof CourierError ? e.code : "network";
        if (code === "x_sign_in_failed") {
          setUsername(null);
          setProblem("That sign-in has expired. Sign in with X again.");
        } else {
          setProblem(
            e instanceof CourierError && e.message && e.message !== e.code
              ? e.message
              : "That did not go through. Nothing was taken.",
          );
        }
      } finally {
        setBusy(null);
      }
    },
    [],
  );

  const done = Object.entries(collected);

  return (
    <div className="shell shell-centred">
      <header className="brandbar brandbar-row">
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

      <section className="card card-pad center">
        {username === undefined ? (
          <p className="sub">Checking…</p>
        ) : !configured ? (
          <>
            <h1 className="title">Not switched on</h1>
            <p className="sub">
              This deployment cannot sign people in with X yet.
            </p>
          </>
        ) : username === null ? (
          <>
            <h1 className="title">Money sent to your handle</h1>
            <p className="sub" style={{ marginTop: 6 }}>
              Sign in with X and anything addressed to you is yours to collect.
              Courier asks X for your handle and nothing else, and never posts
              or follows. X words its own screen more broadly than that: it
              has one permission for reading, so granting it is how you prove
              the handle is yours.
            </p>
            <a className="btn btn-go" style={{ marginTop: 18 }} href={xLoginUrl("/x")}>
              Sign in with X
            </a>
          </>
        ) : (
          <>
            <p className="eyebrow">signed in as</p>
            <h1 className="title">@{username}</h1>

            {problem ? (
              <p className="field-error center" role="alert">
                {problem}
              </p>
            ) : null}

            {claims === null ? (
              <p className="sub" style={{ marginTop: 14 }}>
                Reading the ledger…
              </p>
            ) : claims.length === 0 && done.length === 0 ? (
              <p className="sub" style={{ marginTop: 14 }}>
                Nothing is waiting for you right now.
              </p>
            ) : null}

            {claims && claims.length > 0 ? (
              <ul className="inbox">
                {claims.map((c) => (
                  <li key={c.balanceId} className="inbox-row">
                    <div className="inbox-amount num">{money(c.amount)}</div>
                    <div className="inbox-when">
                      {c.expiresAt ? `goes back ${relative(c.expiresAt)}` : "waiting"}
                    </div>
                    <button
                      className="btn btn-go inbox-go"
                      onClick={() => collect(c.balanceId)}
                      disabled={busy !== null}
                    >
                      {busy === c.balanceId ? (
                        <>
                          <span className="spinner" />
                          Collecting
                        </>
                      ) : (
                        <>Collect</>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}

            {done.map(([balanceId, { result }]) => (
              <div key={balanceId} className="stack" style={{ marginTop: 18 }}>
                <div className="seal seal-ok">
                  <Check size={30} />
                </div>
                <div className="amount-big num" style={{ margin: "8px 0 2px" }}>
                  {money(result.amount)}
                </div>
                <p className="sub" style={{ marginTop: 0 }}>
                  collected into an account only you hold
                </p>
                <CopyRow
                  label="Account"
                  value={result.recipientPublicKey}
                  display={`${result.recipientPublicKey.slice(0, 10)}…${result.recipientPublicKey.slice(-6)}`}
                />
                <CopyRow
                  label="Account key"
                  variant="passphrase"
                  secret
                  value={result.recipientSecret}
                />
                <p className="linkpair">
                  <a
                    className="link-dotted"
                    href={explorerTx(result.txHash, network)}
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
                    href={explorerAccount(result.recipientPublicKey, network)}
                    target="_blank"
                    rel="noreferrer noopener"
                  >
                    See the account
                  </a>
                </p>
              </div>
            ))}

            <p className="hint center" style={{ marginTop: 18 }}>
              <button
                className="btn-link"
                onClick={async () => {
                  await xSignOut();
                  setUsername(null);
                  setClaims(null);
                }}
              >
                Sign out
              </button>
            </p>
          </>
        )}

        <p className="hint center" style={{ marginTop: 16 }}>
          <Link href="/" style={{ textDecoration: "underline", textUnderlineOffset: 3 }}>
            Send money with Courier
          </Link>
        </p>
      </section>
    </div>
  );
}
