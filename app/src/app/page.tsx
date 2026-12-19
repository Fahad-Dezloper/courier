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
import CopyRow from "@/components/CopyRow";
import WalletBar, { type Connected } from "@/components/WalletBar";
import Numpad, { applyKey, clean, type PadKey } from "@/components/Numpad";
import { WalletError } from "@/lib/wallet";
import {
  CourierError,
  createClaim,
  createHandleClaim,
  getSenderLabel,
  setSenderLabel,
  xMe,
  type CreateClaimResult,
  type CreateHandleClaimResult,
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
  /* The wallet the money leaves. Null until one is connected, and nothing can
     be sent while it is null: Courier holds no float to send from. */
  const [wallet, setWallet] = useState<Connected | null>(null);
  const [balanceKey, setBalanceKey] = useState(0);
  const [connectKey, setConnectKey] = useState(0);
  const [handle, setHandle] = useState("");
  const [amount, setAmount] = useState("");
  const [expiresInHours, setExpiresInHours] = useState(72);
  const [sender, setSender] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreateClaimResult | null>(null);
  const [sentToHandle, setSentToHandle] = useState<CreateHandleClaimResult | null>(null);
  const [createdAmount, setCreatedAmount] = useState(0);
  /* null while unknown: the handle tab is neither offered nor refused until
     the server has said whether this deployment can run the X flow at all. */
  const [xReady, setXReady] = useState<boolean | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | null>(null);

  const say = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 1900);
  }, []);

  useEffect(() => {
    setSender(getSenderLabel());
    // One read, on arrival: can this deployment run the X flow? The answer
    // decides whether the handle tab sends or explains itself.
    void xMe().then((me) => setXReady(me.configured));
  }, []);

  const numeric = useMemo(() => Number.parseFloat(amount), [amount]);
  const valid = Number.isFinite(numeric) && numeric > 0;
  /* More than this wallet can send is caught here rather than at the server,
     because the server's refusal arrives after the sender has already pressed
     send and waited for a round trip. */
  const overBalance =
    wallet !== null && valid && wallet.exists && numeric > wallet.sendableXlm;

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
    if (!valid || sending) return;
    if (!wallet) {
      setError("Connect a wallet first. The money leaves your own account.");
      return;
    }
    if (!wallet.exists) {
      setError(
        "This wallet has no Stellar account yet. Put a little XLM in it and try again.",
      );
      return;
    }
    if (overBalance) {
      setError("That is more than this wallet can send.");
      return;
    }
    if (tab === "x" && handle.trim() === "") {
      setError("Type the X handle this is for.");
      return;
    }
    setSending(true);
    setError(null);
    try {
      if (tab === "x") {
        const result = await createHandleClaim({
          amount: numeric,
          expiresInHours,
          handle,
          wallet: wallet.id,
          address: wallet.address,
        });
        setSentToHandle(result);
        setCreatedAmount(numeric);
        return;
      }
      const result = await createClaim({
        amount: numeric,
        expiresInHours,
        wallet: wallet.id,
        address: wallet.address,
      });
      setCreated(result);
      setCreatedAmount(numeric);
    } catch (e) {
      // The engine's refusals are written in sentences a stranger can read
      // (the float is empty, the cap is reached, the amount is too large), so
      // they are shown as they are rather than flattened into one message.
      // Three kinds of refusal reach here and all three are already written
      // as sentences: the engine's (the cap, the float, the amount), the
      // wallet's (cancelled, locked, not allowed), and the server's refusal to
      // co-sign an envelope it did not build.
      setError(
        (e instanceof CourierError || e instanceof WalletError) &&
          e.message &&
          e.message !== (e as CourierError).code
          ? e.message
          : "That did not go through. Nothing left your wallet. Try again.",
      );
    } finally {
      setSending(false);
      // The balance moved, whether or not the send landed. Re-read it.
      setBalanceKey((k) => k + 1);
    }
  }, [tab, handle, valid, sending, numeric, expiresInHours, wallet, overBalance]);

  /* The pad is the primary way in, but this also runs on a desktop, so the
     hardware keyboard has to reach the amount even when the focus is sitting
     on a pad key rather than in the field. Keystrokes aimed at a real input
     are left alone — that field cleans its own value. */
  useEffect(() => {
    if (created || sentToHandle) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;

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
  }, [created, sentToHandle, onPad, onSend]);

  function reset() {
    setCreated(null);
    setSentToHandle(null);
    setAmount("");
    setHandle("");
    setError(null);
  }

  const shareText = created
    ? `I sent you ${moneyShort(createdAmount)}. Open this: ${created.claimUrl}\n\nPasscode: ${created.passphrase}`
    : "";

  /* What the sender posts at them. The handle is in the text because that is
     what makes it arrive: a post that names @alice reaches her notifications,
     and the link is only useful to somebody who sees it. */
  const postText = sentToHandle
    ? `@${sentToHandle.handle} I sent you ${moneyShort(createdAmount)} on Stellar. It is yours: ${sentToHandle.claimUrl}`
    : "";

  return (
    <>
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
              {/* Was an eyebrow, a headline that said the amount "is
                  waiting", and three sentences explaining the network and
                  what to do with the two rows below. The rows are labelled
                  Link and Passphrase and there is a button that copies both,
                  so none of that sentence was carrying anything. What is left
                  is the network and the amount, centred. */}
              <div className="center">
                {/* "testnet" only when the server has said testnet, and it says
                    so in the create response, so the word is right in the first
                    paint. Anything else names the chain and stops there rather
                    than guessing a network at the sender. */}
                <p className="eyebrow">
                  {created.network === "testnet" ? "Stellar testnet" : "Stellar"}
                </p>
                <h1 className="title num" style={{ marginTop: 6 }}>
                  {money(createdAmount)}
                </h1>
              </div>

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

              {/* The network arrives with the claim, so the receipt points at
                  the right explorer from the first paint. It used to be built
                  on a compiled-in network, which on mainnet lands the sender on
                  "transaction not found" and reads as the money not moving. */}
              <p className="hint center" style={{ marginTop: 14 }}>
                <a
                  href={explorerTx(created.txHash, created.network)}
                  target="_blank"
                  rel="noreferrer noopener"
                  style={{ textDecoration: "underline", textUnderlineOffset: 3 }}
                >
                  See the transaction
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
          ) : sentToHandle ? (
            /* ── it is addressed to a handle ─────────────────── */
            <>
              <div className="center">
                <p className="eyebrow">
                  {sentToHandle.network === "testnet" ? "Stellar testnet" : "Stellar"}
                </p>
                <h1 className="title num" style={{ marginTop: 6 }}>
                  {money(createdAmount)}
                </h1>
                <p className="sub" style={{ marginTop: 6 }}>
                  waiting for @{sentToHandle.handle}
                </p>
              </div>

              {/* No passphrase row here, and nothing to keep safe: the key is
                  derived from the handle when X confirms it, so there is no
                  second half of anything for the sender to lose or leak. */}
              <p className="hint center" style={{ marginTop: 14 }}>
                They collect it by signing in with X. Nobody else can, whoever
                has the link. If they never do, it comes back to you.
              </p>

              <div className="stack" style={{ marginTop: 18 }}>
                <CopyRow
                  label="Link"
                  value={sentToHandle.claimUrl}
                  display={`…/claim/${shortId(sentToHandle.balanceId, 8, 6)}`}
                  onCopied={() => say("Link copied")}
                />
              </div>

              <p className="hint center" style={{ marginTop: 14 }}>
                <a
                  href={explorerTx(sentToHandle.txHash, sentToHandle.network)}
                  target="_blank"
                  rel="noreferrer noopener"
                  style={{ textDecoration: "underline", textUnderlineOffset: 3 }}
                >
                  See the transaction
                </a>
              </p>

              <hr className="perf" />

              <div className="stack">
                {/* The post is what delivers it. Opening X's own composer with
                    the text already in it is the shortest path from "sent" to
                    "they know", and it is a link rather than an API call
                    because Courier is not given the right to post as anyone. */}
                <a
                  className="btn btn-primary"
                  href={`https://x.com/intent/post?text=${encodeURIComponent(postText)}`}
                  target="_blank"
                  rel="noreferrer noopener"
                >
                  Post it to @{sentToHandle.handle}
                </a>
                <button
                  className="btn"
                  onClick={async () => {
                    const ok = await copyText(postText);
                    say(ok ? "Copied, ready to paste" : "Copy failed");
                  }}
                >
                  Copy the message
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
              {/* Which wallet, and what it can send. First, because nothing
                  below it means anything until there is an account to send
                  from. */}
              <WalletBar
                value={wallet}
                onChange={setWallet}
                refreshKey={balanceKey}
                openKey={connectKey}
              />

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
                {tab === "x" && xReady === false ? (
                  <span className="tab-note">Not configured</span>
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
                    {xReady === false
                      ? "Sending to a handle is not switched on for this deployment."
                      : "Only that account can collect it. They sign in with X, and the money opens an account that is theirs alone."}
                  </p>
                </div>
              )}

              {/* amount — XLM, not dollars: this build settles in native XLM
                  on Stellar, and the sigil has to say so. Which network's XLM
                  is not known on this screen and is not claimed here. */}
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
                  aria-label="Amount to send, in XLM"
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

              {/* The gap above this button is a class rather than an inline
                  style so the short-screen tiers can close it. */}
              <button
                className="btn btn-primary send-go"
                disabled={
                  // Not disabled when no wallet is connected: there the button
                  // opens the picker, which is the next thing to do rather
                  // than a thing to refuse.
                  (wallet !== null && !valid) ||
                  sending ||
                  overBalance ||
                  (tab === "x" && (handle.trim() === "" || xReady === false))
                }
                onClick={wallet ? onSend : () => setConnectKey((k) => k + 1)}
              >
                {sending ? (
                  <>
                    <span className="spinner" />
                    {tab === "x" ? "Sending" : "Making the link"}
                  </>
                ) : !wallet ? (
                  /* Not a refusal: the next thing to do, said on the button
                     that is already where their hand is. */
                  <>Connect a wallet</>
                ) : overBalance ? (
                  <>More than this wallet can send</>
                ) : tab === "x" ? (
                  /* There is no link on this path, so the button cannot say it
                     is making one. It says where the money is going, which is
                     the one thing worth confirming before it goes. */
                  <>Send to @{handle.trim().replace(/^@/, "") || "them"}</>
                ) : (
                  <>Send</>
                )}
              </button>
            </>
          )}
        </section>
      </div>

      {toast ? (
        <div className="toast" role="status">
          {toast}
        </div>
      ) : null}
    </>
  );
}
