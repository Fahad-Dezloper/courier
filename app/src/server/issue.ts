import "server-only";

import { deriveRecipientKeypair, makeLinkKey, makePassphrase } from "./derive";
import { prepareSend, type PreparedSend } from "./stellar";
import { deriveHandleKeypair, handleMemo } from "./xhandle";

/**
 * Minting a claim, now that the money leaves the sender's own wallet.
 *
 * This used to build *and send* a claim out of a float this server held the
 * key to. It now only builds: everything here produces an unsigned
 * transaction for the sender's wallet to sign, and the sending happens in
 * `submitSend` once the signed envelope comes back.
 *
 * What has not changed is the part that matters — nothing is persisted. The
 * two halves of the key below exist in this function, in the response, and on
 * the sender's screen. The server forgets them as it writes them out, which
 * is why a lost passphrase is unrecoverable and the money has to come back by
 * expiry rather than by support request.
 */

export type PreparedIssue = PreparedSend & {
  /** Goes in the URL fragment. Never logged, never stored server-side. */
  linkKey: string;
  /** Goes in a separate message. Never logged, never stored server-side. */
  passphrase: string;
};

export async function prepareIssue({
  senderPublicKey,
  amountXlm,
  expiresInHours,
}: {
  senderPublicKey: string;
  amountXlm: number;
  expiresInHours: number;
}): Promise<PreparedIssue> {
  const linkKey = makeLinkKey();
  const passphrase = makePassphrase();
  const recipient = deriveRecipientKeypair(linkKey, passphrase);

  const prepared = await prepareSend({
    senderPublicKey,
    amountXlm,
    expiresInHours,
    recipientPublicKey: recipient.publicKey(),
  });

  return { ...prepared, linkKey, passphrase };
}

export type PreparedHandleIssue = PreparedSend & { handle: string };

/**
 * The same, addressed to an X handle.
 *
 * The difference is the whole feature in three lines: there is no link half
 * and no passphrase to hand the sender, because the key is derived from the
 * handle itself (see server/xhandle.ts). Nothing is returned that could claim
 * the money, and nothing is stored that could either. @alice proves she is
 * @alice, the same key is derived again, and the ledger lets her take it.
 */
export async function prepareHandleIssue({
  senderPublicKey,
  handle,
  amountXlm,
  expiresInHours,
}: {
  senderPublicKey: string;
  handle: string;
  amountXlm: number;
  expiresInHours: number;
}): Promise<PreparedHandleIssue> {
  const recipient = deriveHandleKeypair(handle);

  const prepared = await prepareSend({
    senderPublicKey,
    amountXlm,
    expiresInHours,
    recipientPublicKey: recipient.publicKey(),
    memo: handleMemo(handle),
  });

  return { ...prepared, handle };
}
