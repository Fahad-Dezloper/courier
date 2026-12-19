import { ApiError } from "@/server/errors";
import { NETWORK } from "@/server/config";
import { codeOf } from "@/lib/shortid";
import { submitSend } from "@/server/stellar";
import { body, fail, ok } from "@/server/respond";

/**
 * POST /api/claims/submit — the sender's wallet has signed; send it.
 *
 * The transaction arrives from a browser, so it is read operation by
 * operation before the relayer co-signs it: see `inspectSend` in
 * server/stellar.ts, which is where the reasoning lives. The short version is
 * that the relayer's signature commits its own reserve to sponsoring this
 * balance, and a signature is not something to hand to whatever a caller
 * posts.
 *
 * There is no state between the two calls, deliberately. Nothing is written
 * at prepare time, so there is no record for a second request to replay and
 * no table to grow. The envelope carries everything that has to be true, and
 * what cannot be seen in the envelope is not checked twice.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Body = { xdr: string };

export async function POST(req: Request) {
  try {
    const { xdr } = await body<Body>(req);
    if (typeof xdr !== "string" || xdr.length < 100 || xdr.length > 20_000) {
      throw new ApiError("bad_request", "That is not a signed transaction.");
    }

    const sent = await submitSend({ signedXdr: xdr });

    return ok({
      network: NETWORK(),
      balanceId: sent.balanceId,
      /** The eight characters that stand for it in a link. */
      code: codeOf(sent.balanceId),
      txHash: sent.txHash,
      expiresAt: sent.expiresAt,
      amount: sent.amount,
      recipientPublicKey: sent.recipientPublicKey,
      senderPublicKey: sent.senderPublicKey,
    });
  } catch (err) {
    return fail(err);
  }
}
