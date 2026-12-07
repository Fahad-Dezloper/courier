import "server-only";

import { deriveRecipientKeypair, makeLinkKey, makePassphrase } from "./derive";
import { createClaim, type CreatedClaim } from "./stellar";

export type IssuedClaim = CreatedClaim & {
  /** Goes in the URL fragment. Never logged, never stored server-side. */
  linkKey: string;
  /** Goes in a separate message. Never logged, never stored server-side. */
  passphrase: string;
};

/**
 * Mint one claim: both halves of the split key, the account they derive, and
 * the claimable balance addressed to it.
 *
 * Used by the ordinary send endpoint and by the faucet, which is the point —
 * a faucet visitor gets a claim produced by exactly the same code path as a
 * real recipient's, not a special case.
 *
 * Nothing here is persisted. The server forgets both halves the moment the
 * response is written; the only copies are the sender's screen and whatever
 * they paste into a chat. That is the design, and it is also why a lost
 * passphrase is unrecoverable and the money has to come back by reclaim.
 */
export async function issueClaim({
  amountXlm,
  expiresInHours,
}: {
  amountXlm: number;
  expiresInHours: number;
}): Promise<IssuedClaim> {
  const linkKey = makeLinkKey();
  const passphrase = makePassphrase();
  const recipient = deriveRecipientKeypair(linkKey, passphrase);

  const created = await createClaim({
    amountXlm,
    expiresInHours,
    recipientPublicKey: recipient.publicKey(),
  });

  return { ...created, linkKey, passphrase };
}
