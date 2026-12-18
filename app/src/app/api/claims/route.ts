import { ApiError } from "@/server/errors";
import {
  MAX_SEND_XLM,
  MIN_HANDLE_SEND_XLM,
  NETWORK,
  SEND_PER_IP_PER_HOUR,
  X_CONFIGURED,
} from "@/server/config";
import { issueClaim, issueHandleClaim } from "@/server/issue";
import { normaliseHandle } from "@/server/xhandle";
import { clientIp, humanWait, reserve } from "@/server/ratelimit";
import { body, fail, ok } from "@/server/respond";

/**
 * POST /api/claims — create a claim.
 *
 * This is the server half of `createClaim` in src/lib/courier.ts. It exists so
 * that the sender's secret, the relayer's secret and the derivation of the
 * recipient key all stay on this side of the network: the browser posts an
 * amount and gets back two strings it is responsible for delivering.
 *
 * It spends real float and has no authentication, so three caps stand in place
 * of one: a per-address speed bump, a daily budget measured off the ledger, and
 * the float floor. For a product with accounts, this is where they would go.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The submission queue waits up to STELLAR_SEQUENCE_WAIT_MS (30s) for a turn
 *  on an account, and each Horizon call gets up to 20s. A platform limit
 *  below that kills the request before the app can answer "busy" itself,
 *  which looks to the caller like a lost payment rather than a refusal. */
export const maxDuration = 60;

const HOUR = 3_600_000;

type Body = { amount: number; expiresInHours: number; handle?: string };

export async function POST(req: Request) {
  try {
    const { amount, expiresInHours, handle: rawHandle } = await body<Body>(req);

    // Two kinds of send through one endpoint, because everything except who
    // the claim is addressed to is identical: the caps, the budget, the float
    // floor and the engine are the same code either way.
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
        `This demo caps a single link at ${MAX_SEND_XLM()} XLM.`,
        400,
      );
    }

    // The floor is seconds rather than hours on purpose: the reclaim path is
    // only testable end to end if a link can be made to expire while someone
    // is watching. The UI offers 24 hours, 3 days and 7 days.
    const hours = Number(expiresInHours);
    if (!Number.isFinite(hours) || hours < 1 / 240 || hours > 24 * 30) {
      throw new ApiError(
        "bad_request",
        "Pick a return window between 15 seconds and 30 days.",
      );
    }

    const ip = reserve(`send:${clientIp(req)}`, SEND_PER_IP_PER_HOUR(), HOUR);
    if (!ip.ok) {
      throw new ApiError(
        "rate_limited",
        `That is a lot of links. Try again in ${humanWait(ip.retryAfterMs)}.`,
        429,
      );
    }

    try {
      if (handle) {
        const claim = await issueHandleClaim({
          handle,
          amountXlm: value,
          expiresInHours: hours,
        });
        return ok({
          network: NETWORK(),
          handle: claim.handle,
          balanceId: claim.balanceId,
          txHash: claim.txHash,
          expiresAt: claim.expiresAt,
          amount: claim.amount,
          recipientPublicKey: claim.recipientPublicKey,
          // Deliberately absent: linkKey and passphrase. There are none. The
          // key is derived from the handle when @alice proves it is hers, so
          // there is nothing here for the sender to keep, lose or forward.
        });
      }

      const claim = await issueClaim({ amountXlm: value, expiresInHours: hours });
      return ok({
        // Which network this claim is on, so the sender's screen can label it
        // without a second round trip. The alternative was a follow-up read
        // whose failure left the badge saying nothing, and a receipt link
        // withheld until it answered.
        network: NETWORK(),
        balanceId: claim.balanceId,
        linkKey: claim.linkKey,
        passphrase: claim.passphrase,
        txHash: claim.txHash,
        expiresAt: claim.expiresAt,
        amount: claim.amount,
        recipientPublicKey: claim.recipientPublicKey,
      });
    } catch (err) {
      // Nothing was created, so the caller should not lose their slot.
      ip.release();
      throw err;
    }
  } catch (err) {
    return fail(err);
  }
}
