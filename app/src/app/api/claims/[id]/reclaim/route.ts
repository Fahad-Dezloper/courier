import { ApiError } from "@/server/errors";
import { balanceIdFrom, returnToSender } from "@/server/stellar";
import { body, fail, ok } from "@/server/respond";

/**
 * POST /api/claims/<code>/reclaim — send an unclaimed claim back.
 *
 * Open on purpose, and harmless, for a reason that is now structural rather
 * than a shrug: the destination is not in the request. It is read off the
 * ledger — the account that created the balance — so the only thing a
 * stranger can accomplish by calling this is returning somebody's money to
 * them a little sooner than the sweep would have.
 *
 * The ledger is the other half of that: the relayer's claimant is not
 * satisfiable until a day after the sender's own deadline, so this cannot
 * take a claim the recipient still has a right to, or one the sender is still
 * holding open.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The submission queue waits up to STELLAR_SEQUENCE_WAIT_MS (30s) for a turn
 *  on an account, and each Horizon call gets up to 20s. A platform limit
 *  below that kills the request before the app can answer "busy" itself,
 *  which looks to the caller like a lost payment rather than a refusal. */
export const maxDuration = 60;

type Body = { balanceId?: string };

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id: given } = await ctx.params;
    const { balanceId: hint } = await body<Body>(req).catch(() => ({}) as Body);

    const id = await balanceIdFrom(given, hint);
    if (!id) {
      throw new ApiError("not_found", "There is no claim here to return.", 404);
    }

    const result = await returnToSender({ balanceId: id });
    return ok({
      txHash: result.txHash,
      amount: result.amount,
      destination: result.destination,
    });
  } catch (err) {
    return fail(err);
  }
}
