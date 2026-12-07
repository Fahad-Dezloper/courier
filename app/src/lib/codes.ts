/**
 * The failure vocabulary, shared by the server routes and the browser client.
 *
 * It lives in its own file so a route handler can import the union without
 * dragging in `courier.ts`, which touches `window`.
 *
 * The first seven are the codes the UI already renders differently and must
 * not change. The rest were added when the real engine landed: the UI falls
 * through to its generic "nothing left your balance" message for them, and the
 * faucet page at /try renders them explicitly.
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
  | "server_misconfigured";
