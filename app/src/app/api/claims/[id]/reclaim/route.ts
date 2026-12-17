import { reclaim } from "@/server/stellar";
import { fail, ok } from "@/server/respond";

/**
 * POST /api/claims/<balanceId>/reclaim — the sender takes the money back.
 *
 * Open on purpose, and harmless: the only possible destination is the sender's
 * own account, the one that put the money there, and the ledger refuses the
 * operation until the deadline predicate is satisfiable. A stranger calling
 * this can at worst push money back to Courier's own float.
 *
 * In a product with accounts this would still be authenticated, so that one
 * sender cannot pull back another sender's unclaimed link early — but with a
 * single shared float there is no "another sender" yet.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The submission queue waits up to STELLAR_SEQUENCE_WAIT_MS (30s) for a turn
 *  on an account, and each Horizon call gets up to 20s. A platform limit
 *  below that kills the request before the app can answer "busy" itself,
 *  which looks to the caller like a lost payment rather than a refusal. */
export const maxDuration = 60;

export async function POST(
  _req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await ctx.params;
    const result = await reclaim({ balanceId: id });
    return ok({ txHash: result.txHash });
  } catch (err) {
    return fail(err);
  }
}
