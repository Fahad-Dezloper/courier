import { StrKey } from "@stellar/stellar-sdk";

import { IS_MAINNET } from "@/server/config";
import { ApiError, badRequest } from "@/server/errors";
import { clientIp, humanWait, reserve } from "@/server/ratelimit";
import { body, fail, ok } from "@/server/respond";
import { walletFloat } from "@/server/stellar";

/**
 * POST /api/faucet — open a Stellar account for a wallet that has none.
 *
 * Stellar will not hold an address until somebody pays its base reserve, so a
 * freshly generated keypair cannot receive anything, cannot sign anything that
 * costs a fee, and does not exist as far as the ledger is concerned. On
 * mainnet that first XLM has to come from a person. On testnet it comes from
 * friendbot, which is exactly what this route is: a button on top of friendbot
 * so a visitor can get from "connected" to "can send" without leaving Courier
 * to find a faucet.
 *
 * It is not a float and it does not spend Courier's money. Friendbot pays, out
 * of lumens that are worth nothing, and only on testnet.
 *
 * Three things keep it narrow:
 *
 *   - mainnet is refused outright, before anything is read. There is no
 *     configuration that turns this on against real money.
 *   - an account that already exists is refused. Friendbot only opens
 *     accounts; it will not top one up, so asking twice is a mistake worth
 *     naming rather than a request worth forwarding.
 *   - per-IP and global caps, because the route is unauthenticated and
 *     friendbot is a shared resource this deployment does not own.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const FRIENDBOT = "https://friendbot.stellar.org";

const HOUR = 60 * 60 * 1000;
/** One wallet per visitor is the honest case; three leaves room for a retry. */
const PER_IP_PER_HOUR = 3;
/** A ceiling on what this deployment will ask of somebody else's faucet. */
const GLOBAL_PER_HOUR = 60;

export async function POST(req: Request) {
  try {
    if (IS_MAINNET()) {
      throw new ApiError(
        "server_misconfigured",
        "There is no faucet on mainnet. Real lumens have to come from somewhere real.",
        404,
      );
    }

    const { address } = await body<{ address: string }>(req);
    if (typeof address !== "string" || !StrKey.isValidEd25519PublicKey(address)) {
      // Not a checksum lecture: the one thing the caller can act on is that
      // this is not a Stellar address.
      throw badRequest("That is not a Stellar address.");
    }

    // Asked before the caps are spent, so a wallet that is already open does
    // not burn somebody else's slot saying so.
    const before = await walletFloat(address);
    if (before.exists) {
      throw badRequest(
        "This wallet already has a Stellar account. The faucet only opens new ones.",
      );
    }

    const mine = reserve(`faucet:ip:${clientIp(req)}`, PER_IP_PER_HOUR, HOUR);
    if (!mine.ok) {
      throw new ApiError(
        "rate_limited",
        `The faucet has given this browser enough for now. Try again in ${humanWait(mine.retryAfterMs)}.`,
        429,
      );
    }

    const all = reserve("faucet:global", GLOBAL_PER_HOUR, HOUR);
    if (!all.ok) {
      mine.release();
      throw new ApiError(
        "rate_limited",
        `The faucet is busy. Try again in ${humanWait(all.retryAfterMs)}.`,
        429,
      );
    }

    let res: Response;
    try {
      res = await fetch(`${FRIENDBOT}?addr=${encodeURIComponent(address)}`, {
        cache: "no-store",
      });
    } catch {
      mine.release();
      all.release();
      throw new ApiError(
        "network",
        "The testnet faucet did not answer. Nothing happened; try again.",
        502,
      );
    }

    if (!res.ok) {
      mine.release();
      all.release();
      throw new ApiError(
        "network",
        "The testnet faucet refused. Nothing happened; try again in a moment.",
        502,
        `friendbot ${res.status}`,
      );
    }

    // Read the ledger rather than trusting the answer: friendbot returning 200
    // and the account being usable are two different claims, and the button
    // that called this is about to re-read the balance anyway.
    const after = await walletFloat(address);
    return ok({
      address,
      exists: after.exists,
      balanceXlm: after.balanceXlm,
      sendableXlm: after.sendableXlm,
    });
  } catch (err) {
    return fail(err);
  }
}
