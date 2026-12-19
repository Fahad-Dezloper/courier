/**
 * The eight characters that stand for a claim in a URL.
 *
 * A Stellar claimable balance id is 72 hex characters: an 8-character type
 * prefix (`00000000`) and then 64 characters of hash. Putting all of that in
 * a path made a link long enough that people stopped reading it, which for a
 * link you are asking a stranger to trust is a real cost.
 *
 * So the URL carries the first eight characters of the hash instead, and the
 * full id is found again from them. Two ways, in this order:
 *
 *   1. the link's own fragment carries the id, so there is nothing to look up
 *   2. failing that, the server asks the ledger for the balances it sponsors
 *      and finds the one whose id starts this way
 *
 * The second path is what makes a handle claim work, because those links have
 * no fragment at all. Neither path needs a database: the ledger is the index,
 * which is the same answer this product gives everywhere else.
 *
 * Eight hex characters is 32 bits. Two outstanding claims colliding needs
 * about 65,000 of them live at once before it is an even bet, and a collision
 * is resolved rather than fatal — the full id in the fragment wins, and a
 * handle claim that cannot be told apart is reported as not found rather than
 * guessed at.
 */

/** 72 hex characters: what Horizon calls a claimable balance. */
export function looksLikeBalanceId(value: string): boolean {
  return /^[0-9a-f]{72}$/i.test(value);
}

/** 8 hex characters: what a link says. */
export function looksLikeCode(value: string): boolean {
  return /^[0-9a-f]{8}$/i.test(value);
}

/**
 * The code for a balance id. Takes the first eight characters *after* the
 * type prefix, because the prefix is the same on every claim ever made and
 * eight identical characters would stand for nothing.
 */
export function codeOf(balanceId: string): string {
  const id = balanceId.toLowerCase();
  return looksLikeBalanceId(id) ? id.slice(8, 16) : id.slice(0, 8);
}

/** Does this id belong to that code? */
export function codeMatches(code: string, balanceId: string): boolean {
  return codeOf(balanceId) === code.toLowerCase();
}
