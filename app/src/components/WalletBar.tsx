"use client";

import { useCallback, useEffect, useState } from "react";

import { walletBalance } from "@/lib/courier";
import {
  connectWallet,
  detectWallets,
  forgetWallet,
  rememberedWallet,
  WalletError,
  type WalletChoice,
  type WalletId,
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
 * The balance it shows is the *spendable* balance less the fee, not the
 * balance. An account's own minimum reserve cannot move, and a screen that
 * shows a sender 1.0 XLM they cannot send is a screen that earns a failed
 * transaction.
 */

export type Connected = {
  id: WalletId;
  address: string;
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
  const [choices, setChoices] = useState<WalletChoice[] | null>(null);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState<WalletId | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (id: WalletId, address: string) => {
      try {
        const b = await walletBalance(address);
        onChange({
          id,
          address,
          sendableXlm: b.sendableXlm,
          balanceXlm: b.balanceXlm,
          exists: b.exists,
        });
      } catch {
        // The ledger read failed, not the connection. Keep the wallet and
        // show nothing rather than dropping the sender back to square one.
        onChange({ id, address, sendableXlm: 0, balanceXlm: 0, exists: true });
      }
    },
    [onChange],
  );

  // On arrival: which wallets are installed, and did this browser connect one
  // before? Reconnecting a remembered address reads the ledger but raises no
  // wallet prompt — nothing is signed here.
  useEffect(() => {
    let live = true;
    void detectWallets().then((w) => {
      if (live) setChoices(w);
    });
    const last = rememberedWallet();
    if (last) void load(last.id, last.address);
    return () => {
      live = false;
    };
  }, [load]);

  useEffect(() => {
    if (refreshKey > 0 && value) void load(value.id, value.address);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey]);

  useEffect(() => {
    if (openKey > 0) setPicking(true);
  }, [openKey]);

  const connect = useCallback(
    async (id: WalletId) => {
      setBusy(id);
      setError(null);
      try {
        const address = await connectWallet(id);
        await load(id, address);
        setPicking(false);
      } catch (e) {
        setError(
          e instanceof WalletError
            ? e.message
            : "That wallet did not answer. Try another one.",
        );
      } finally {
        setBusy(null);
      }
    },
    [load],
  );

  function disconnect() {
    forgetWallet();
    onChange(null);
    setPicking(false);
    setError(null);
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
          <button type="button" className="wallet-change" onClick={disconnect}>
            Change
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="wallet wallet-off">
      {picking ? (
        <div className="wallet-pick">
          {(choices ?? []).map((w) => (
            <button
              key={w.id}
              type="button"
              className="wallet-option"
              disabled={busy !== null}
              onClick={() =>
                w.installed === false
                  ? window.open(w.installUrl, "_blank", "noopener")
                  : connect(w.id)
              }
            >
              <span className="wallet-option-name">{w.name}</span>
              <span className="wallet-option-note">
                {busy === w.id
                  ? "waiting for the wallet"
                  : w.installed === false
                    ? "not installed — get it"
                    : w.note}
              </span>
            </button>
          ))}
          {error ? <p className="field-error">{error}</p> : null}
          <button
            type="button"
            className="btn-link"
            style={{ margin: "2px auto 0" }}
            onClick={() => setPicking(false)}
          >
            Not now
          </button>
        </div>
      ) : (
        <button
          type="button"
          className="wallet-connect"
          onClick={() => setPicking(true)}
        >
          Connect a wallet
        </button>
      )}
    </div>
  );
}
