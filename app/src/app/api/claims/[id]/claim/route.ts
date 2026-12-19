import { ApiError } from "@/server/errors";
import { BadLinkKeyError, deriveRecipientKeypair } from "@/server/derive";
import { balanceIdFrom, claimFunds, getClaimStatus } from "@/server/stellar";
import { clientIp, humanWait, reserve } from "@/server/ratelimit";
import { body, fail, ok } from "@/server/respond";

/**
 * POST /api/claims/<balanceId>/claim — redeem.
 *
 * The browser posts the two halves of the split key; this handler derives the
 * recipient account from them (scrypt, ~0.3-0.8 s), then submits the
 * relayer-sponsored redemption transaction.
 *
 * Why the halves come here at all, rather than being combined in the browser:
 * the redemption needs two signatures in one atomic transaction, one of them
 * the relayer's. Signing in the browser would mean either shipping the relayer
 * key (never) or a second round trip to co-sign an envelope. The halves travel
 * in a POST body over TLS, not in a URL, so they stay out of access logs; the
 * server derives, signs, and forgets.
 *
 * Both halves are required. Either one alone cannot produce the keypair that
 * the on-chain claimant list will accept, and a wrong passphrase is rejected
 * by comparing the derived public key against that list before anything is
 * submitted — so a guess costs a Horizon read, never a transaction fee.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The submission queue waits up to STELLAR_SEQUENCE_WAIT_MS (30s) for a turn
 *  on an account, and each Horizon call gets up to 20s. A platform limit
 *  below that kills the request before the app can answer "busy" itself,
 *  which looks to the caller like a lost payment rather than a refusal. */
export const maxDuration = 60;

const HOUR = 3_600_000;

/** Guessing the passphrase offline is cheaper than guessing it here, so this
 *  cap is about not letting anyone use our CPU to do it: each attempt costs a
 *  64 MiB scrypt. */
const ATTEMPTS_PER_IP_PER_HOUR = 30;

type Body = { linkKey: string; passphrase: string; balanceId?: string };

export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  try {
    const { id: given } = await ctx.params;
    const { linkKey, passphrase, balanceId: hint } = await body<Body>(req);

    if (!linkKey) {
      // The fragment never arrived: a hand-retyped or truncated link.
      throw new ApiError(
        "not_found",
        "This link is missing the part after the # and cannot be opened.",
        404,
      );
    }
    if (!passphrase || !passphrase.trim()) {
      throw new ApiError(
        "bad_passphrase",
        "Type the passphrase that came with the link.",
        400,
      );
    }

    const id = await balanceIdFrom(given, hint);
    if (!id) {
      throw new ApiError(
        "not_found",
        "This link does not lead anywhere. It may have been collected already.",
        404,
      );
    }

    const slot = reserve(`claim:${clientIp(req)}`, ATTEMPTS_PER_IP_PER_HOUR, HOUR);
    if (!slot.ok) {
      throw new ApiError(
        "rate_limited",
        `Too many attempts. Try again in ${humanWait(slot.retryAfterMs)}.`,
        429,
      );
    }

    let recipient;
    try {
      recipient = deriveRecipientKeypair(linkKey, passphrase);
    } catch (err) {
      if (err instanceof BadLinkKeyError) {
        throw new ApiError(
          "not_found",
          "This link looks cut short. Ask the sender for the whole thing.",
          404,
        );
      }
      throw err;
    }

    const result = await claimFunds({ recipient, balanceId: id });

    return ok({
      recipientPublicKey: result.recipientPublicKey,
      /* The account's own key, handed back to the person who just proved they
         own it. This is not a new disclosure: the caller posted both halves of
         the split key a moment ago, and this secret is a pure function of
         those two, so they could derive it themselves with the constants in
         derive.ts. Without it the money is theirs on the ledger and unusable
         everywhere else, because nothing in the product would ever let them
         sign with it. Never stored, here or in the browser. */
      recipientSecret: recipient.secret(),
      amount: result.amount,
      txHash: result.txHash,
      operations: result.operations,
      accountCreated: result.accountCreated,
    });
  } catch (err) {
    return fail(err);
  }
}

/**
 * GET is the same read as /api/claims/<id>, kept so that a probe of this URL
 * in a browser address bar says something useful instead of 405.
 */
export async function GET(
  _req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await ctx.params;
    return ok(await getClaimStatus({ balanceId: id }));
  } catch (err) {
    return fail(err);
  }
}
