import { sweepExpired } from "@/server/stellar";
import { CRON_SECRET } from "@/server/config";
import { fail, ok } from "@/server/respond";
import { timingSafeEqual } from "node:crypto";

/**
 * GET /api/cron/sweep — bring home every claim whose deadline has passed.
 *
 * Run on a schedule (see vercel.json). Until this existed, "unclaimed money
 * returns itself" was only true in the sense that the sender *could* take it
 * back; nothing ever did. That left two problems, and the second is the one
 * that matters:
 *
 *   1. Money sat in limbo indefinitely, and the float shrank by the amount of
 *      every link anyone ever ignored.
 *   2. A claim link is protected by a four-word passphrase. That is thirty-six
 *      bits, and it is defensible only while the link is worth less than the
 *      cost of guessing it. The defence everyone reached for was "a claim is
 *      only open for a few days" — but the recipient's claimant never expires,
 *      so a leaked link stayed spendable for as long as nobody noticed. The
 *      sweep is what makes the time-window argument true rather than merely
 *      comforting.
 *
 * Unlike the other routes this one is authenticated, because it is not the
 * recipient's money it moves and there is no ledger predicate stopping a
 * stranger from calling it early and often. Vercel Cron sends
 * `Authorization: Bearer $CRON_SECRET` on scheduled invocations.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A sweep is several transactions, each taking about a ledger. */
export const maxDuration = 300;

/** Constant-time compare, so the secret cannot be recovered a byte at a time. */
function presented(req: Request): boolean {
  const expected = CRON_SECRET();
  if (!expected) return false;
  const header = req.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  const a = Buffer.from(token);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export async function GET(req: Request) {
  // 404 rather than 401: an unauthenticated caller learns nothing about
  // whether this route exists, which is the only thing it could learn here.
  if (!presented(req)) {
    return new Response("Not found", { status: 404 });
  }
  try {
    const result = await sweepExpired();
    return ok({
      swept: result.swept.length,
      failed: result.failed.length,
      balances: result.swept,
    });
  } catch (err) {
    return fail(err);
  }
}
