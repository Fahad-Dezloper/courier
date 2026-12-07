import { getClaimStatus } from "@/server/stellar";
import { fail, ok } from "@/server/respond";

/**
 * GET /api/claims/<balanceId> — read a claim's state off the ledger.
 *
 * No secret of any kind is involved: a claimable balance and its claimants are
 * public ledger data. The handler is here rather than in the browser only
 * because the browser should not have to know what Horizon is.
 *
 * Note what is NOT returned: the sender's display name. That is not on the
 * ledger, and this server stores nothing, so the name travels in the link
 * fragment and is merged in client-side (see src/lib/courier.ts).
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await ctx.params;
    const status = await getClaimStatus({ balanceId: id });
    return ok(status);
  } catch (err) {
    return fail(err);
  }
}
