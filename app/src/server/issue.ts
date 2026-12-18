import "server-only";

import { deriveRecipientKeypair, makeLinkKey, makePassphrase } from "./derive";
import { createClaim, type CreatedClaim } from "./stellar";
import { deriveHandleKeypair, handleMemo } from "./xhandle";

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

export type IssuedHandleClaim = CreatedClaim & { handle: string };

/**
 * Mint one claim addressed to an X handle.
 *
 * The difference from `issueClaim` above is the whole feature in three lines:
 * there is no link half and no passphrase to hand the sender, because the key
 * is derived from the handle itself (see server/xhandle.ts). Nothing is
 * returned that could claim the money, and nothing is stored that could
 * either. @alice proves she is @alice, the same key is derived again, and the
 * ledger lets her take it.
 *
 * The sender gets a URL to post at her and nothing more.
 */
export async function issueHandleClaim({
  handle,
  amountXlm,
  expiresInHours,
}: {
  handle: string;
  amountXlm: number;
  expiresInHours: number;
}): Promise<IssuedHandleClaim> {
  const recipient = deriveHandleKeypair(handle);

  const created = await createClaim({
    amountXlm,
    expiresInHours,
    recipientPublicKey: recipient.publicKey(),
    memo: handleMemo(handle),
  });

  return { ...created, handle };
}
