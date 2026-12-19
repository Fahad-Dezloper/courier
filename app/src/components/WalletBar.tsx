"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { walletBalance } from "@/lib/courier";
import {
  connectWallet,
  forgetWallet,
  rememberedWallet,
  WalletError,
} from "@/lib/wallet";
import { money, shortId } from "@/lib/format";

/**
 * The strip above the amount: which wallet is connected, and what it can send.
 *
 * It is the first thing on the send screen because it is the first thing that
 * has to be true. Courier does not hold the money any more — the claim is
 * created out of the sender's own account and signed in their own wallet — so
 * until a wallet is connected there is nothing to send and the amount field is
 * a form with no subject.
 *
 * The picker itself is not drawn here. It is the Stellar Wallets Kit's modal,
 * which knows every wallet in the ecosystem and which of them this browser
 * actually has; this component only opens it and reports what came back.
 *
 * The balance it shows is the *spendable* balance less the fee, not the
 * balance. An account's own minimum reserve cannot move, and a screen that
 * shows a sender 1.0 XLM they cannot send is a screen that earns a failed
 * transaction.
 */

export type Connected = {
  id: string;
  address: string;
  /** What the wallet calls itself, for error messages that name it. */
  name: string;
  /** The most that can go into one claim right now. */
  sendableXlm: number;
  balanceXlm: number;
  exists: boolean;
};

export default function WalletBar({
  value,
  onChange,
  refreshKey = 0,
  openKey = 0,
}: {
  value: Connected | null;
  onChange: (next: Connected | null) => void;
  /** Bumped by the parent after a send, to re-read the balance. */
  refreshKey?: number;
  /** Bumped by the parent to open the picker — the send button says "connect
   *  a wallet", and a button that says that has to do it. */
  openKey?: number;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One modal at a time: the button and the parent's openKey can both ask.
  const open = useRef(false);

  const load = useCallback(
    async (w: { id: string; address: string; name: string }) => {
      try {
        const b = await walletBalance(w.address);
        onChange({
          ...w,
          sendableXlm: b.sendableXlm,
          balanceXlm: b.balanceXlm,
          exists: b.exists,
        });
      } catch {
        // The ledger read failed, not the connection. Keep the wallet and
        // show nothing rather than dropping the sender back to square one.
        onChange({ ...w, sendableXlm: 0, balanceXlm: 0, exists: true });
      }
    },
    [onChange],
  );

  // On arrival: did this browser connect a wallet before? Restoring it reads
  // the ledger but raises no wallet prompt — nothing is signed here.
  useEffect(() => {
    let live = true;
    void rememberedWallet().then((last) => {
      if (live && last) void load(last);
    });
    return () => {
      live = false;
    };
  }, [load]);

  useEffect(() => {
    if (refreshKey > 0 && value) void load(value);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey]);

  const connect = useCallback(async () => {
    if (open.current) return;
    open.current = true;
    setBusy(true);
    setError(null);
    try {
      const picked = await connectWallet();
      // null means they shut the modal. That is an answer, not a failure.
      if (picked) await load(picked);
    } catch (e) {
      setError(
        e instanceof WalletError
          ? e.message
          : "That wallet did not answer. Try another one.",
      );
    } finally {
      open.current = false;
      setBusy(false);
    }
  }, [load]);

  useEffect(() => {
    if (openKey > 0) void connect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openKey]);

  async function disconnect() {
    onChange(null);
    setError(null);
    await forgetWallet();
  }

  if (value) {
    return (
      <div className="wallet">
        <div className="wallet-who">
          <span className="wallet-dot" aria-hidden="true" />
          <span className="wallet-addr num" title={value.address}>
            {shortId(value.address, 4, 4)}
          </span>
        </div>
        <div className="wallet-right">
          {value.exists ? (
            <span className="wallet-bal num">{money(value.sendableXlm)}</span>
          ) : (
            <span className="wallet-bal wallet-empty">not funded yet</span>
          )}
          <button
            type="button"
            className="wallet-change"
            onClick={() => void disconnect()}
          >
            Change
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="wallet wallet-off">
      <button
        type="button"
        className="wallet-connect"
        disabled={busy}
        onClick={() => void connect()}
      >
        {busy ? "Waiting for your wallet" : "Connect a wallet"}
      </button>
      {error ? <p className="field-error wallet-error">{error}</p> : null}
    </div>
  );
}
