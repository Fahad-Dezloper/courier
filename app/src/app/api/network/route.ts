import { IS_MAINNET, NETWORK, NETWORK_PASSPHRASE } from "@/server/config";
import { ok } from "@/server/respond";

/**
 * GET /api/network — which chain this deployment settles on.
 *
 * The browser cannot work this out for itself and must not guess. Every other
 * answer that carries a network (a created claim, a wallet read) only arrives
 * after the visitor has done something; this one is readable on arrival, so
 * the page can say "testnet" before anybody connects a wallet or types an
 * amount.
 *
 * `faucet` is a capability, not a second copy of the network: it says whether
 * POST /api/faucet will do anything on this deployment, so the button that
 * calls it can be absent rather than present-and-broken.
 *
 * `networkPassphrase` is here so the wallet layer can be pointed at the right
 * chain on arrival rather than at the first send. The kit has to be told
 * something when it initialises, and without this it is told mainnet and
 * corrected later — which is fine for signing, since the prepared transaction
 * carries the passphrase, but means the connect modal opens on the wrong
 * network on a testnet deployment.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET() {
  return ok({
    network: NETWORK(),
    networkPassphrase: NETWORK_PASSPHRASE(),
    faucet: !IS_MAINNET(),
  });
}
