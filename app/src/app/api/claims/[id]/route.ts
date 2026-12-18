import { getClaimStatus, memoOf } from "@/server/stellar";
import { fail, ok } from "@/server/respond";
import { handleFromMemo } from "@/server/xhandle";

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

    // Only while it is still outstanding, and only to put a name on the
    // screen. A resolved claim needs no label, and a second Horizon read on
    // every poll of a dead link is a read for nothing.
    //
    // The handle is read from the creating transaction's memo, which anyone
    // can see on the ledger. It decides what the screen says and nothing else
    // — collecting the money means deriving a key from a handle X confirmed,
    // and a memo cannot put a key in a claimant list.
    const handle =
      status.state === "pending"
        ? handleFromMemo(await memoOf(id).catch(() => null))
        : null;

    return ok({ ...status, handle });
  } catch (err) {
    return fail(err);
  }
}
