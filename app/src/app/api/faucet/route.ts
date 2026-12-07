import { ApiError } from "@/server/errors";
import {
  FAUCET_AMOUNT_XLM,
  FAUCET_EXPIRES_HOURS,
  FAUCET_GLOBAL_PER_DAY,
  FAUCET_PER_IP_PER_DAY,
  MIN_SENDER_FLOAT_XLM,
  relayerKeypair,
  senderKeypair,
} from "@/server/config";
import { issueClaim } from "@/server/issue";
import { readFloat } from "@/server/stellar";
import { clientIp, humanWait, reserve, used } from "@/server/ratelimit";
import { fail, ok } from "@/server/respond";

/**
 * ───────────────────────────────────────────────────────────────────────────
 * THE FAUCET
 * ───────────────────────────────────────────────────────────────────────────
 *
 * POST /api/faucet mints a fresh claim out of Courier's own testnet float and
 * hands the caller both halves of its split key. /try then walks them through
 * the ordinary recipient flow with it.
 *
 * A claimable balance can be claimed exactly once, so every visitor needs
 * their own: there is no single link that could be printed on a slide.
 *
 * Three ways this says no, all of them in plain sentences rather than stack
 * traces:
 *
 *   - the per-IP cap          FAUCET_PER_IP_PER_DAY in 24 rolling hours
 *   - the global cap          FAUCET_GLOBAL_PER_DAY in 24 rolling hours
 *   - the float floor         sender spendable below COURIER_MIN_FLOAT_XLM,
 *                             or a relayer that can no longer sponsor an
 *                             account reserve
 *
 * The float floor is checked against the ledger on every request, which makes
 * it the one cap that survives a cold start (see the note in ratelimit.ts).
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DAY = 24 * 3_600_000;

/** What the relayer must be able to lock to open one recipient account:
 *  two base reserves plus a little for fees. */
const RELAYER_HEADROOM_XLM = 1.05;

async function floatCheck(amount: number) {
  const sender = await readFloat(senderKeypair().publicKey());
  const relayer = await readFloat(relayerKeypair().publicKey());

  if (!sender.exists || !relayer.exists) {
    throw new ApiError(
      "server_misconfigured",
      "The faucet is not set up on this network yet.",
      503,
      `sender exists=${sender.exists} relayer exists=${relayer.exists}`,
    );
  }

  if (sender.spendableXlm < Math.max(MIN_SENDER_FLOAT_XLM(), amount + 1)) {
    throw new ApiError(
      "insufficient_funds",
      "The faucet has run dry for now. Everything else on this page still works, there is just nothing left to hand out.",
      503,
      `sender spendable ${sender.spendableXlm} below floor ${MIN_SENDER_FLOAT_XLM()}`,
    );
  }

  if (relayer.spendableXlm < RELAYER_HEADROOM_XLM) {
    throw new ApiError(
      "insufficient_funds",
      "The faucet cannot open new accounts right now, so a link would not be claimable. Nothing was created.",
      503,
      `relayer spendable ${relayer.spendableXlm} < ${RELAYER_HEADROOM_XLM}`,
    );
  }

  return { sender, relayer };
}

/** GET /api/faucet — what /try shows before the visitor asks for anything. */
export async function GET(req: Request) {
  try {
    const amount = FAUCET_AMOUNT_XLM();
    const ip = clientIp(req);

    const mine = used(`faucet:ip:${ip}`, DAY);
    const all = used("faucet:global", DAY);

    let ready = true;
    let message: string | null = null;
    try {
      await floatCheck(amount);
    } catch (err) {
      ready = false;
      message = err instanceof ApiError ? err.message : "The faucet is unavailable.";
    }

    return ok({
      amount: String(amount),
      expiresInHours: FAUCET_EXPIRES_HOURS(),
      perIpPerDay: FAUCET_PER_IP_PER_DAY(),
      globalPerDay: FAUCET_GLOBAL_PER_DAY(),
      usedByYouToday: mine,
      usedTodayHere: all,
      ready,
      message,
    });
  } catch (err) {
    return fail(err);
  }
}

export async function POST(req: Request) {
  try {
    const amount = FAUCET_AMOUNT_XLM();
    const ip = clientIp(req);

    // Global cap first: when the day's budget is gone, one person's quota
    // should not be spent learning that.
    const global = reserve("faucet:global", FAUCET_GLOBAL_PER_DAY(), DAY);
    if (!global.ok) {
      throw new ApiError(
        "rate_limited",
        `The faucet has handed out its budget for today. It opens again in about ${humanWait(global.retryAfterMs)}.`,
        429,
      );
    }

    const mine = reserve(`faucet:ip:${ip}`, FAUCET_PER_IP_PER_DAY(), DAY);
    if (!mine.ok) {
      global.release();
      throw new ApiError(
        "rate_limited",
        `You have already taken the faucet's limit from this connection. Try again in about ${humanWait(mine.retryAfterMs)}.`,
        429,
      );
    }

    try {
      await floatCheck(amount);

      const claim = await issueClaim({
        amountXlm: amount,
        expiresInHours: FAUCET_EXPIRES_HOURS(),
      });

      return ok({
        balanceId: claim.balanceId,
        linkKey: claim.linkKey,
        passphrase: claim.passphrase,
        amount: claim.amount,
        expiresAt: claim.expiresAt,
        txHash: claim.txHash,
        recipientPublicKey: claim.recipientPublicKey,
      });
    } catch (err) {
      // No claim was created, so neither cap should have been charged.
      mine.release();
      global.release();
      throw err;
    }
  } catch (err) {
    return fail(err);
  }
}
