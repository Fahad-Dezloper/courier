import { ApiError } from "@/server/errors";
import { NETWORK } from "@/server/config";
import { fail, ok } from "@/server/respond";
import { listForClaimant } from "@/server/stellar";
import { deriveHandleKeypair } from "@/server/xhandle";
import { sessionOf } from "@/server/xauth";

/**
 * GET /api/x/inbox — everything waiting for the signed-in handle.
 *
 * One Horizon query against the ledger: every outstanding claimable balance
 * whose claimant is the key derived from this handle. No database is consulted
 * because none exists; the ledger is the index.
 *
 * Requires a session, and answers about that session's handle only. There is
 * no way to ask this endpoint about somebody else's handle, which is why it
 * takes no parameters at all.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(req: Request) {
  try {
    const identity = sessionOf(req);
    if (!identity) {
      throw new ApiError("x_sign_in_failed", "Sign in with X first.", 401);
    }

    const derived = deriveHandleKeypair(identity.username);
    const waiting = await listForClaimant(derived.publicKey());

    const now = Date.now();
    return ok({
      network: NETWORK(),
      username: identity.username,
      claims: waiting
        // An expired balance is still on the ledger until the sweep takes it,
        // and offering it would be a button that cannot work: after the
        // deadline the sender's claimant is the satisfiable one.
        .filter((c) => !c.expiresAt || Date.parse(c.expiresAt) > now)
        .map((c) => ({
          balanceId: c.balanceId,
          amount: c.amount,
          expiresAt: c.expiresAt,
        })),
    });
  } catch (err) {
    return fail(err);
  }
}
