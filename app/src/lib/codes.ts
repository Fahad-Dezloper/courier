/**
 * The failure vocabulary, shared by the server routes and the browser client.
 *
 * It lives in its own file so a route handler can import the union without
 * dragging in `courier.ts`, which touches `window`.
 *
 * The first seven are the codes the UI already renders differently and must
 * not change. The rest were added when the real engine landed: the UI falls
 * through to its generic "nothing left your balance" message for them. The
 * faucet page that used to render them explicitly has been removed along with
 * the route behind it, so the generic message is now the only renderer.
 */
export type CourierErrorCode =
  | "not_found"
  | "bad_passphrase"
  | "already_claimed"
  | "already_reclaimed"
  | "expired"
  | "not_expired_yet"
  | "network"
  // added with the real engine
  | "insufficient_funds"
  | "rate_limited"
  | "amount_too_large"
  | "bad_request"
  | "server_misconfigured"
  /**
   * The one code that does not mean "nothing happened".
   *
   * A transaction was submitted and Stellar stopped answering before saying
   * whether it applied. The engine resolves almost all of these by looking the
   * hash up on the ledger (see server/retry.ts); this is what is left when even
   * that fails. The UI must not offer to retry on it — the money may already
   * have moved — which is why it is a code of its own rather than `network`.
   */
  | "submit_unconfirmed"
  // added with sending to an X handle
  /** X was asked who this browser is and did not say. Nothing moved. */
  | "x_sign_in_failed"
  /** Signed in, but as somebody else: this money is addressed to another
   *  handle. Deliberately distinct from `bad_passphrase` — one is a typo, this
   *  one means the right answer is to sign in as the person it is for. */
  | "wrong_handle"
  /** Signing in with X is not set up on this deployment. A configuration
   *  answer, not a refusal of the caller. */
  | "x_not_configured"
  /** Below the floor a handle send has to clear to open an account the
   *  recipient alone holds. See MIN_HANDLE_SEND_XLM in server/config.ts. */
  | "amount_too_small"
  // added when sending moved to the sender's own wallet
  /** The connected wallet has an address but no Stellar account: nobody has
   *  ever put XLM in it, so the ledger does not hold it yet. Not an error on
   *  Courier's side, and the fix is the recipient's own: fund the account. */
  | "account_not_funded"
  /** The signed transaction handed back is not the one Courier prepared. The
   *  server refuses to add its signature rather than sponsoring whatever the
   *  caller substituted. */
  | "not_the_transaction"
  /** The wallet signed, but for the other network. */
  | "wrong_network";
