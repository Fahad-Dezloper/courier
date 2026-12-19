import { ApiError } from "@/server/errors";
import { CLAIM_PER_X_USER_PER_HOUR, NETWORK, ORIGIN } from "@/server/config";
import { humanWait, reserve } from "@/server/ratelimit";
import { fail, ok } from "@/server/respond";
import { balanceIdFrom, claimToOwnAccount } from "@/server/stellar";
import { sessionOf } from "@/server/xauth";
import { deriveHandleKeypair, handleTag } from "@/server/xhandle";

/**
 * POST /api/claims/<balanceId>/claim-x
 *
 * Collect a claim addressed to an X handle. The passphrase path's equivalent
 * is the route next door; the difference is only what counts as proof.
 *
 * What authorises this is not the URL, not a memo, and not anything the caller
 * sends in the body — the body is empty. It is the signed session cookie this
 * server wrote after X confirmed the handle, turned back into a Stellar key
 * and looked for in the balance's claimant list. A caller who is signed in as
 * somebody else gets `wrong_handle` and no transaction is built.
 *
 * The money does not stay in the derived account: see `claimToOwnAccount`.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const HOUR = 3_600_000;

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id: given } = await ctx.params;

    // The session cookie is SameSite=Lax, so a browser will not send it on a
    // cross-site POST in the first place. This is the second lock on the same
    // door: a request that announces a different origin is refused outright
    // rather than being allowed to move money on a recipient's behalf.
    const origin = req.headers.get("origin");
    if (origin && origin !== ORIGIN()) {
      throw new ApiError("bad_request", "That request did not come from Courier.", 403);
    }

    // A handle claim's URL carries no fragment, so the eight characters in
    // the path are all there is: the full id is resolved off the ledger.
    const id = await balanceIdFrom(given);
    if (!id) {
      throw new ApiError("not_found", "There is nothing here to collect.", 404);
    }

    const identity = sessionOf(req);
    if (!identity) {
      throw new ApiError(
        "x_sign_in_failed",
        "Sign in with X to collect this.",
        401,
      );
    }

    // Counted per X identity rather than per address: the identity is the
    // thing being rate limited, and it survives a change of network.
    const slot = reserve(
      `claimx:${handleTag(identity.username)}`,
      CLAIM_PER_X_USER_PER_HOUR(),
      HOUR,
    );
    if (!slot.ok) {
      throw new ApiError(
        "rate_limited",
        `Too many collections just now. Try again in ${humanWait(slot.retryAfterMs)}.`,
        429,
      );
    }

    try {
      const result = await claimToOwnAccount({
        derived: deriveHandleKeypair(identity.username),
        balanceId: id,
      });

      return ok({
        network: NETWORK(),
        username: identity.username,
        /* The account this money is now in, and its key. Generated for this
           claim, handed back once, stored nowhere — the same disclosure the
           link path makes, and for the same reason: an account whose key the
           holder never sees is not theirs. */
        recipientPublicKey: result.ownPublicKey,
        recipientSecret: result.ownSecret,
        amount: result.amount,
        txHash: result.txHash,
        operations: result.operations.length,
        accountCreated: true,
      });
    } catch (err) {
      // Nothing was collected, so the attempt should not cost them a slot.
      slot.release();
      throw err;
    }
  } catch (err) {
    return fail(err);
  }
}
