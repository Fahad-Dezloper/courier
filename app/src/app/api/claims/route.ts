import { ApiError } from "@/server/errors";
import {
  MAX_SEND_XLM,
  MIN_HANDLE_SEND_XLM,
  NETWORK,
  SEND_PER_IP_PER_HOUR,
  X_CONFIGURED,
} from "@/server/config";
import { prepareHandleIssue, prepareIssue } from "@/server/issue";
import { normaliseHandle } from "@/server/xhandle";
import { clientIp, humanWait, reserve } from "@/server/ratelimit";
import { body, fail, ok } from "@/server/respond";

/**
 * POST /api/claims — build a send for the sender's wallet to sign.
 *
 * It used to create the claim outright, out of a float this server held the
 * key to. The money is the sender's own now, so this endpoint stops one step
 * short: it answers with an unsigned transaction, their wallet signs it, and
 * `/api/claims/submit` takes it back.
 *
 * What still happens on this side is everything that must not happen in a
 * browser: deriving the recipient key, choosing the claimants and their
 * deadlines, and deciding what Courier is willing to put its own sponsorship
 * behind. The browser never sees a secret and never builds a transaction.
 *
 * Nothing is spent here and nothing is remembered — the response is the only
 * copy of the two key halves, and the transaction it carries is worthless
 * until the sender signs it.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const HOUR = 3_600_000;

type Body = {
  amount: number;
  expiresInHours: number;
  handle?: string;
  /** The connected wallet's address. The money leaves this account. */
  sender: string;
};

export async function POST(req: Request) {
  try {
    const { amount, expiresInHours, handle: rawHandle, sender } = await body<Body>(req);

    if (typeof sender !== "string" || !/^G[A-Z2-7]{55}$/.test(sender)) {
      throw new ApiError("bad_request", "Connect a wallet first.");
    }

    // Two kinds of send through one endpoint, because everything except who
    // the claim is addressed to is identical.
    const handle = rawHandle === undefined ? null : normaliseHandle(rawHandle);
    if (rawHandle !== undefined && !handle) {
      throw new ApiError(
        "bad_request",
        "That is not an X handle. Letters, numbers and underscores, up to fifteen.",
      );
    }
    if (handle && !X_CONFIGURED()) {
      throw new ApiError(
        "x_not_configured",
        "Sending to an X handle is not switched on for this deployment.",
        503,
      );
    }

    const value = Number(amount);
    if (!Number.isFinite(value) || value <= 0) {
      throw new ApiError("bad_request", "Enter an amount above zero.");
    }
    // A handle send has a floor as well as a ceiling, and the floor is
    // arithmetic rather than policy: the claim ends by opening an account the
    // recipient alone holds, and a Stellar account cannot be opened below the
    // minimum balance. See MIN_HANDLE_SEND_XLM.
    if (handle && value < MIN_HANDLE_SEND_XLM()) {
      throw new ApiError(
        "amount_too_small",
        `A send to an X handle has to be at least ${MIN_HANDLE_SEND_XLM()} XLM, because it opens an account for them.`,
        400,
      );
    }
    if (value > MAX_SEND_XLM()) {
      throw new ApiError(
        "amount_too_large",
        `Courier caps a single claim at ${MAX_SEND_XLM()} XLM.`,
        400,
      );
    }

    const hours = Number(expiresInHours);
    if (!Number.isFinite(hours) || hours < 1 / 240 || hours > 24 * 30) {
      throw new ApiError(
        "bad_request",
        "Pick a return window between 15 seconds and 30 days.",
      );
    }

    // Still per address, and still a speed bump rather than a gate. What it
    // protects is no longer a float — it is the relayer's willingness to
    // sponsor reserves, which is finite in exactly the same way.
    const ip = reserve(`send:${clientIp(req)}`, SEND_PER_IP_PER_HOUR(), HOUR);
    if (!ip.ok) {
      throw new ApiError(
        "rate_limited",
        `That is a lot of claims. Try again in ${humanWait(ip.retryAfterMs)}.`,
        429,
      );
    }

    try {
      if (handle) {
        const prepared = await prepareHandleIssue({
          senderPublicKey: sender,
          handle,
          amountXlm: value,
          expiresInHours: hours,
        });
        return ok({
          network: NETWORK(),
          handle: prepared.handle,
          xdr: prepared.xdr,
          networkPassphrase: prepared.networkPassphrase,
          expiresAt: prepared.expiresAt,
          amount: prepared.amount,
          recipientPublicKey: prepared.recipientPublicKey,
          // Deliberately absent: linkKey and passphrase. There are none. The
          // key is derived from the handle when @alice proves it is hers.
        });
      }

      const prepared = await prepareIssue({
        senderPublicKey: sender,
        amountXlm: value,
        expiresInHours: hours,
      });
      return ok({
        network: NETWORK(),
        xdr: prepared.xdr,
        networkPassphrase: prepared.networkPassphrase,
        linkKey: prepared.linkKey,
        passphrase: prepared.passphrase,
        expiresAt: prepared.expiresAt,
        amount: prepared.amount,
        recipientPublicKey: prepared.recipientPublicKey,
      });
    } catch (err) {
      // Nothing was built, so the caller should not lose their slot.
      ip.release();
      throw err;
    }
  } catch (err) {
    return fail(err);
  }
}
