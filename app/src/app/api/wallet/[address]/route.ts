import { MAX_SEND_XLM, NETWORK } from "@/server/config";
import { walletFloat } from "@/server/stellar";
import { fail, ok } from "@/server/respond";

/**
 * GET /api/wallet/<address> — what this wallet can send.
 *
 * A public read of public ledger data, proxied through the server for one
 * reason: the Horizon URL and the network are server configuration, and a
 * browser that knew them could disagree with the server about which chain this
 * deployment is on. One source, one answer.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  ctx: { params: Promise<{ address: string }> },
) {
  try {
    const { address } = await ctx.params;
    const float = await walletFloat(address);
    return ok({
      network: NETWORK(),
      address,
      exists: float.exists,
      balanceXlm: float.balanceXlm,
      spendableXlm: float.spendableXlm,
      sendableXlm: float.sendableXlm,
      maxSendXlm: MAX_SEND_XLM(),
    });
  } catch (err) {
    return fail(err);
  }
}
