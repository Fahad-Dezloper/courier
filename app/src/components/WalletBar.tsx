"use client";

import { useCallback, useEffect, useRef } from "react";

import { walletBalance } from "@/lib/courier";
import {
  connectWallet,
  forgetWallet,
  rememberedWallet,
  WalletError,
} from "@/lib/wallet";
import { Logout } from "@/components/icons";
import { shortId } from "@/lib/format";

/**
 * Which wallet the money leaves from — the address, and nothing else.
 *
 * It used to be a strip: address on the left, spendable balance on the right,
 * a "Change" link, and the words "not funded yet" when the account did not
 * exist. All of that was answering a question nobody had asked yet. A balance
 * only matters against an amount, and an amount does not exist until it is
 * typed, so the balance moved to where the amount is: the send button, which
 * refuses and says why. What is left here is identity — this address is the
 * one that will be debited — and the way out of it.
 *
 * There is no connect button here either. The screen has one primary action at
 * the bottom; when no wallet is connected that button says "Connect a wallet"
 * and opens the picker. Two buttons for one job is what made this screen look
 * like a form.
 *
 * The picker itself is the Stellar Wallets Kit's modal, which knows every
 * wallet in the ecosystem and which of them this browser actually has. This
 * component opens it and reports what came back.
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
  /** The server's ceiling on a single claim, so the screen can refuse an
   *  over-cap amount without a round trip. */
  maxSendXlm: number;
};

export default function WalletBar({
  value,
  onChange,
  onError,
  onBusy,
  refreshKey = 0,
  openKey = 0,
}: {
  value: Connected | null;
  onChange: (next: Connected | null) => void;
  /** Wallet refusals are shown by the parent, under the button that asked. */
  onError?: (message: string | null) => void;
  /** So the one primary button can say it is waiting for the wallet. */
  onBusy?: (busy: boolean) => void;
  /** Bumped by the parent after a send, to re-read the balance. */
  refreshKey?: number;
  /** Bumped by the parent to open the picker — the send button says "connect
   *  a wallet", and a button that says that has to do it. */
  openKey?: number;
}) {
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
          maxSendXlm: b.maxSendXlm,
        });
      } catch {
        // The ledger read failed, not the connection. Keep the wallet and
        // assume nothing: `exists` true and a zero balance would refuse every
        // amount, so the send path is left to find out for itself.
        onChange({
          ...w,
          sendableXlm: Number.POSITIVE_INFINITY,
          balanceXlm: 0,
          exists: true,
          maxSendXlm: Number.POSITIVE_INFINITY,
        });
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
    onBusy?.(true);
    onError?.(null);
    try {
      const picked = await connectWallet();
      // null means they shut the modal. That is an answer, not a failure.
      if (picked) await load(picked);
    } catch (e) {
      onError?.(
        e instanceof WalletError
          ? e.message
          : "That wallet did not answer. Try another one.",
      );
    } finally {
      open.current = false;
      onBusy?.(false);
    }
    // onError/onBusy are the parent's setState, stable in practice; listing
    // them here would re-create connect on every parent render and re-fire the
    // openKey effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  useEffect(() => {
    if (openKey > 0) void connect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openKey]);

  const disconnect = useCallback(async () => {
    onChange(null);
    onError?.(null);
    await forgetWallet();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onChange]);

  // Nothing connected: the bottom button is the whole story.
  if (!value) return null;

  /* The address is the button. Hovering it slides the logout glyph out from
     under the address and lifts a panel behind the pair, which is the whole
     affordance: there is no visible control until the pointer is on the one
     thing it would act on. */
  return (
    <button
      type="button"
      className="wallet-pill"
      title={value.address}
      aria-label={`Disconnect ${value.name}, ${value.address}`}
      onClick={() => void disconnect()}
    >
      <span className="wallet-dot" aria-hidden="true" />
      <span className="wallet-addr num">{shortId(value.address, 4, 4)}</span>
      <span className="wallet-out" aria-hidden="true">
        <Logout size={15} />
      </span>
    </button>
  );
}
