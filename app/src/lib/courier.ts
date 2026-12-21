/**
 * courier.ts — the single integration boundary between the UI and the
 * Stellar engine.
 *
 * It used to be a localStorage mock. It is now a thin browser client for the
 * route handlers under `src/app/api/`, which hold the Stellar engine, the
 * relayer key and the key derivation. The four function signatures the UI
 * imports did not change, so no screen changed with them.
 *
 * What this file is allowed to know: amounts, balance ids, the two halves of
 * the split key, and HTTP. What it must never know: a relayer or sender
 * secret. Nothing here reads `process.env`, and no `NEXT_PUBLIC_` variable
 * exists for it to read — the Stellar configuration lives entirely in
 * `src/server/config.ts`.
 *
 * ── the link, and why half of it lives after the # ────────────────────────
 *
 * A claim link looks like:
 *
 *     https://host/claim/<balanceId>#k=<linkKey>&from=<sender name>
 *
 * Everything after the `#` is a URL fragment, which browsers never put on the
 * wire. It reaches this file and nothing else: not an access log, not a proxy,
 * not a Referer header, not Vercel's request logs. `linkKey` is one half of
 * the key that derives the recipient's Stellar account; the passphrase the
 * sender delivers separately is the other half. See `src/server/derive.ts` for
 * the derivation itself.
 *
 * So `claimFunds({ balanceId, passphrase })` keeps its two-argument shape: it
 * picks the link half out of `window.location.hash` itself. The UI never has
 * to hold it.
 *
 * `from` is in the fragment for a different reason: the sender's display name
 * is not ledger data and this backend stores nothing, so the name travels
 * inside the link and is merged into the status client-side. It is cosmetic,
 * and like everything else in a bearer link, whoever holds the link can edit
 * it.
 */

import type { CourierErrorCode } from "./codes";
import type { Network } from "./format";
import { codeOf } from "./shortid";
import { SITE_ORIGIN } from "./site";
import { signWithWallet } from "./wallet";

export type { CourierErrorCode };

// ── types (unchanged from the mock) ─────────────────────────────────────────

export type ClaimState = "pending" | "claimed" | "reclaimed" | "missing";

export type CreateClaimInput = {
  /** Amount in XLM, as a decimal number. Which network's XLM is the server's
   *  business: it answers with it on the claim-status read. */
  amount: number;
  /** How long the sender's funds stay locked before they can take them back. */
  expiresInHours: number;
  /** The account the money leaves. Its wallet signs; the server never holds
   *  a key that can spend a sender's money. */
  address: string;
};

export type CreateClaimResult = {
  balanceId: string;
  claimUrl: string;
  /** Short, human-sayable. Deliberately NOT part of claimUrl. */
  passphrase: string;
  txHash: string;
  /**
   * Which network the claim was made on, straight from the create response.
   *
   * It arrives with the claim rather than after it, so the send screen can
   * label the network and link the receipt in the same paint. Null only if the
   * server answered with something other than the two known words, which the
   * screen reads as "do not name a network" rather than as a default.
   */
  network: Network | null;
};

export type ClaimFundsInput = {
  balanceId: string;
  passphrase: string;
};

export type ClaimFundsResult = {
  recipientPublicKey: string;
  /** The claimed account's own secret, so the money can actually be spent.
   *  Held in memory for the life of the screen and never written anywhere. */
  recipientSecret: string;
  amount: number;
  txHash: string;
};

export type ReclaimInput = { balanceId: string };

export type ReclaimResult = { txHash: string };

export type GetClaimStatusInput = { balanceId: string };

export type GetClaimStatusResult = {
  state: ClaimState;
  /**
   * The X handle this claim is addressed to, when it is addressed to one.
   *
   * Read off the creating transaction's memo, which is public ledger data. It
   * decides which screen the recipient sees and nothing else: collecting means
   * proving the handle to X, and no memo can make a key a claimant.
   */
  handle: string | null;
  amount: number;
  /** ISO 8601. The moment the sender may take the money back. */
  expiresAt: string;
  senderLabel: string;
  /**
   * Which network this claim lives on, straight from the server.
   *
   * The screens used to compile "Stellar testnet" into their copy and link
   * every receipt to the testnet explorer. On mainnet that tells a recipient
   * their real money is play money, so the network travels with the claim.
   *
   * `null` only on the one path that never reaches the server: a link whose
   * fragment did not survive the trip, below. Nothing is known about that
   * claim, the network included, and guessing a word here would put the guess
   * on screen. The screens treat null as "do not name a network".
   */
  network: Network | null;
};

export class CourierError extends Error {
  code: CourierErrorCode;
  constructor(code: CourierErrorCode, message?: string) {
    super(message ?? code);
    this.name = "CourierError";
    this.code = code;
  }
}

// ── the fragment ───────────────────────────────────────────────────────────

/** Parses `#k=...&from=...`. Returns empty values rather than throwing on a
 *  link that was mangled in transit. */
export function readFragment(): {
  linkKey: string | null;
  from: string | null;
  /** The full balance id, when the link carries it: the URL path holds only
   *  eight characters of it now. */
  balanceId: string | null;
} {
  if (typeof window === "undefined")
    return { linkKey: null, from: null, balanceId: null };
  try {
    const raw = window.location.hash.replace(/^#/, "");
    if (!raw) return { linkKey: null, from: null, balanceId: null };
    const params = new URLSearchParams(raw);
    const k = params.get("k");
    const b = params.get("b");
    return {
      balanceId: b && /^[0-9a-f]{72}$/i.test(b.trim()) ? b.trim().toLowerCase() : null,
      linkKey: k && k.trim() ? k.trim() : null,
      from: params.get("from"),
    };
  } catch {
    return { linkKey: null, from: null, balanceId: null };
  }
}

export function buildClaimUrl(
  balanceId: string,
  linkKey?: string,
  from?: string,
): string {
  // SITE_ORIGIN, not a second spelling of the host. The apex and www are
  // different origins, and a redirect between them DROPS THE URL FRAGMENT in
  // some clients — the fragment carries half the decryption key, so a link
  // built on the host that redirects arrives unopenable. One constant,
  // src/lib/site.ts, decides which host that is.
  const origin =
    typeof window !== "undefined" && window.location
      ? window.location.origin
      : SITE_ORIGIN;
  // Eight characters, not seventy-two. The full id travels in the fragment
  // beside the key, so a link claim resolves without the server looking
  // anything up; a handle claim has no fragment and is resolved off the
  // ledger instead. See lib/shortid.ts.
  const base = `${origin}/claim/${codeOf(balanceId)}`;
  if (!linkKey) return base;
  const frag = new URLSearchParams({ k: linkKey, b: balanceId });
  if (from && from.trim()) frag.set("from", from.trim());
  return `${base}#${frag.toString()}`;
}

// ── HTTP ───────────────────────────────────────────────────────────────────

type ApiFailure = { error?: CourierErrorCode; message?: string };

async function call<T>(
  path: string,
  init?: { method?: "GET" | "POST"; body?: unknown },
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: init?.method ?? "GET",
      headers: init?.body ? { "content-type": "application/json" } : undefined,
      body: init?.body ? JSON.stringify(init.body) : undefined,
      cache: "no-store",
    });
  } catch {
    // Offline, DNS, a dropped connection: never a reason to say money moved.
    throw new CourierError("network", "Courier could not be reached.");
  }

  let payload: unknown = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }

  if (!res.ok) {
    const fail = (payload ?? {}) as ApiFailure;
    throw new CourierError(fail.error ?? "network", fail.message);
  }

  return payload as T;
}

// ── the four functions the UI uses ─────────────────────────────────────────

/**
 * Send, from the sender's own wallet.
 *
 * Three steps, because the middle one is a human pressing confirm:
 *
 *   1. the server builds the transaction and hands it back unsigned
 *   2. the wallet signs it, which is where the sender sees the amount and the
 *      fee and can refuse
 *   3. the server co-signs for the sponsorship and submits it
 *
 * Nothing moves until step three, and a sender who closes the wallet at step
 * two has spent nothing. The two halves of the key come back in step one and
 * are kept here, in this browser, exactly as before — the server still stores
 * neither.
 */
export async function createClaim({
  amount,
  expiresInHours,
  address,
}: CreateClaimInput): Promise<CreateClaimResult> {
  const sender = getSenderLabel();

  const prepared = await call<{
    network?: Network;
    xdr: string;
    networkPassphrase: string;
    linkKey: string;
    passphrase: string;
    expiresAt: string;
    amount: string;
  }>("/api/claims", {
    method: "POST",
    body: { amount, expiresInHours, sender: address },
  });

  const signedXdr = await signWithWallet({
    xdr: prepared.xdr,
    networkPassphrase: prepared.networkPassphrase,
    address,
  });

  const sent = await call<{
    network?: Network;
    balanceId: string;
    code: string;
    txHash: string;
    expiresAt: string;
    amount: string;
  }>("/api/claims/submit", { method: "POST", body: { xdr: signedXdr } });

  const claimUrl = buildClaimUrl(sent.balanceId, prepared.linkKey, sender);

  // The sender's own copy. This is the only record of either half of the key
  // anywhere — the server deliberately keeps none — so a sender who clears
  // this browser can no longer re-send the link, only wait for the claim to
  // expire and come back.
  remember({
    balanceId: sent.balanceId,
    amount: Number(sent.amount),
    passphrase: prepared.passphrase,
    linkKey: prepared.linkKey,
    senderLabel: sender,
    createdAt: new Date().toISOString(),
    expiresAt: sent.expiresAt,
    txHash: sent.txHash,
  });

  return {
    balanceId: sent.balanceId,
    claimUrl,
    passphrase: prepared.passphrase,
    txHash: sent.txHash,
    // Same guard as the status path: the two known words or nothing.
    network: asNetwork(sent.network ?? prepared.network),
  };
}

/** What this wallet can put into a claim right now, read off the ledger. */
export async function walletBalance(address: string): Promise<{
  exists: boolean;
  balanceXlm: number;
  spendableXlm: number;
  sendableXlm: number;
  maxSendXlm: number;
  network: Network | null;
}> {
  const res = await call<{
    network?: Network;
    exists: boolean;
    balanceXlm: number;
    spendableXlm: number;
    sendableXlm: number;
    maxSendXlm: number;
  }>(`/api/wallet/${encodeURIComponent(address)}`);
  return { ...res, network: asNetwork(res.network) };
}

/**
 * Which chain this deployment settles on, readable before anybody connects
 * anything. `faucet` says whether `fundTestWallet` will do something here, so
 * the page can leave the button out rather than show one that always fails.
 */
export async function networkInfo(): Promise<{
  network: Network | null;
  networkPassphrase: string;
  faucet: boolean;
}> {
  const res = await call<{
    network?: Network;
    networkPassphrase?: string;
    faucet?: boolean;
  }>("/api/network");
  return {
    network: asNetwork(res.network),
    networkPassphrase: res.networkPassphrase ?? "",
    faucet: res.faucet === true,
  };
}

/**
 * Ask the testnet faucet to open a Stellar account for this wallet.
 *
 * Only meaningful when `networkInfo().faucet` is true; the server refuses on
 * mainnet whatever the browser believes. Returns the balance as the ledger
 * holds it afterwards, so the caller does not have to guess how long to wait
 * before re-reading.
 */
export async function fundTestWallet(address: string): Promise<{
  exists: boolean;
  balanceXlm: number;
  sendableXlm: number;
}> {
  return call<{ exists: boolean; balanceXlm: number; sendableXlm: number }>(
    "/api/faucet",
    { method: "POST", body: { address } },
  );
}

export async function claimFunds({
  balanceId,
  passphrase,
}: ClaimFundsInput): Promise<ClaimFundsResult> {
  const { linkKey, balanceId: hint } = readFragment();
  if (!linkKey) {
    // Half the key is simply not here. Nothing to send to the server.
    throw new CourierError(
      "not_found",
      "This link is missing the part after the #.",
    );
  }

  const result = await call<{
    recipientPublicKey: string;
    recipientSecret: string;
    amount: string;
    txHash: string;
  }>(`/api/claims/${encodeURIComponent(balanceId)}/claim`, {
    method: "POST",
    body: { linkKey, passphrase, balanceId: hint ?? undefined },
  });

  return {
    recipientPublicKey: result.recipientPublicKey,
    recipientSecret: result.recipientSecret,
    amount: Number(result.amount),
    txHash: result.txHash,
  };
}

export async function reclaim({ balanceId }: ReclaimInput): Promise<ReclaimResult> {
  const result = await call<{ txHash: string }>(
    `/api/claims/${encodeURIComponent(balanceId)}/reclaim`,
    { method: "POST", body: { balanceId: readFragment().balanceId ?? undefined } },
  );
  settle(balanceId, "reclaimed", result.txHash);
  return result;
}

export async function getClaimStatus({
  balanceId,
}: GetClaimStatusInput): Promise<GetClaimStatusResult> {
  const { linkKey, from, balanceId: hint } = readFragment();

  // A link whose fragment did not survive the trip cannot be claimed no matter
  // what the ledger says, and "this link does not lead anywhere" is the screen
  // that tells a recipient the truth about it.
  const status = await call<{
    state: ClaimState;
    amount: string;
    expiresAt: string | null;
    network?: Network;
    handle?: string | null;
  }>(
    `/api/claims/${encodeURIComponent(balanceId)}` +
      (hint ? `?b=${encodeURIComponent(hint)}` : ""),
  );

  const handle = typeof status.handle === "string" ? status.handle : null;

  // A link whose fragment did not survive the trip cannot be claimed no matter
  // what the ledger says, and "this link does not lead anywhere" is the screen
  // that tells a recipient the truth about it.
  //
  // A claim addressed to an X handle has no fragment to lose — the key is
  // derived from the handle, not carried in the URL — so the test is "no link
  // half and no handle either", and it is made after the server has answered
  // rather than before. Making it first, as this did when every claim was a
  // link claim, told every X recipient their money did not exist.
  if (typeof window !== "undefined" && !linkKey && !handle) {
    return {
      state: "missing",
      amount: 0,
      expiresAt: new Date(0).toISOString(),
      senderLabel: from ?? "",
      network: asNetwork(status.network),
      handle: null,
    };
  }

  if (status.state === "claimed" || status.state === "reclaimed") {
    settle(balanceId, status.state);
  }

  return {
    state: status.state,
    handle,
    amount: Number(status.amount ?? 0),
    // A resolved balance is off the ledger, so its deadline is unreadable.
    // The sender's own record has it; a stranger's browser does not, and the
    // claim screen only uses the date on the pending path.
    expiresAt:
      status.expiresAt ??
      recall(balanceId)?.expiresAt ??
      new Date(0).toISOString(),
    senderLabel: from ?? recall(balanceId)?.senderLabel ?? "",
    network: asNetwork(status.network),
  };
}

/** The two words the server is allowed to answer with, and nothing else: an
 *  unrecognised value is no better than no answer, and pretending it is one of
 *  the two would put the pretence on a screen. */
function asNetwork(value: unknown): Network | null {
  return value === "public" || value === "testnet" ? value : null;
}

// ── the sender's own notebook (this browser only) ──────────────────────────
//
// The engine's README is explicit that Horizon history is not an accounting
// system, and this backend stores nothing at all, so the sender's record of
// what they sent lives here. It holds both halves of the key, which is what
// makes "copy the link again" possible — and means clearing site data loses
// the link for good.

export type SentLink = {
  balanceId: string;
  amount: number;
  passphrase: string;
  claimUrl: string;
  createdAt: string;
  expiresAt: string;
  status: "waiting" | "claimed" | "returned" | "expired";
  settleTxHash?: string;
  txHash: string;
};

type Record_ = {
  balanceId: string;
  amount: number;
  /** Both empty on a handle send: there is no link half and no passphrase,
   *  because the recipient's key is derived from the handle they prove. */
  passphrase: string;
  linkKey: string;
  /** Set on a handle send, so the sender's own history can say who it went to
   *  rather than showing a link that opens nothing for them. */
  handle?: string;
  senderLabel: string;
  createdAt: string;
  expiresAt: string;
  txHash: string;
  state?: ClaimState;
  settleTxHash?: string;
};

const STORE_KEY = "courier.claims.v2";
const SENDER_KEY = "courier.sender.v1";
/** Whatever the sender has not typed a name into, a stranger's claim page
 *  still has to say who sent it. A neutral word, not a person's name: the
 *  default used to ship one developer's name as the "from" on every link made
 *  in a browser that had never set one. */
const DEFAULT_SENDER = "Someone";

// localStorage throws outright in some private-browsing modes, so every
// access is wrapped and an in-memory copy is authoritative for the tab.
let memory: Record_[] | null = null;

function readStore(): Record_[] {
  if (memory) return memory;
  let parsed: Record_[] = [];
  try {
    const raw = window.localStorage.getItem(STORE_KEY);
    if (raw) {
      const value = JSON.parse(raw);
      if (Array.isArray(value)) parsed = value as Record_[];
    }
  } catch {
    /* private window, blocked site data, or corrupt JSON */
  }
  memory = parsed;
  return memory;
}

function writeStore(records: Record_[]): void {
  memory = records;
  try {
    window.localStorage.setItem(STORE_KEY, JSON.stringify(records));
  } catch {
    /* memory copy still stands for this tab */
  }
}

function remember(record: Record_): void {
  try {
    writeStore([{ ...record, state: "pending" }, ...readStore()]);
  } catch {
    /* no store, no notebook; the claim itself is unaffected */
  }
}

function recall(balanceId: string): Record_ | undefined {
  try {
    return readStore().find((r) => r.balanceId === balanceId);
  } catch {
    return undefined;
  }
}

function settle(balanceId: string, state: ClaimState, txHash?: string): void {
  try {
    const records = readStore();
    const record = records.find((r) => r.balanceId === balanceId);
    if (!record) return;
    record.state = state;
    if (txHash) record.settleTxHash = txHash;
    writeStore(records);
  } catch {
    /* ignore */
  }
}

export function getSenderLabel(): string {
  try {
    const v = window.localStorage.getItem(SENDER_KEY);
    if (v && v.trim()) return v.trim();
  } catch {
    /* ignore */
  }
  return DEFAULT_SENDER;
}

export function setSenderLabel(label: string): void {
  try {
    window.localStorage.setItem(SENDER_KEY, label.trim() || DEFAULT_SENDER);
  } catch {
    /* ignore */
  }
}

/** Links created in this browser, newest first. */
export function listSentLinks(): SentLink[] {
  return readStore()
    .map<SentLink>((r) => ({
      balanceId: r.balanceId,
      amount: r.amount,
      passphrase: r.passphrase,
      claimUrl: buildClaimUrl(r.balanceId, r.linkKey, r.senderLabel),
      createdAt: r.createdAt,
      expiresAt: r.expiresAt,
      status:
        r.state === "claimed"
          ? "claimed"
          : r.state === "reclaimed"
            ? "returned"
            : Date.parse(r.expiresAt) <= Date.now()
              ? "expired"
              : "waiting",
      settleTxHash: r.settleTxHash,
      txHash: r.txHash,
    }))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

/** The passphrase, for the sender's own list only. */
export function getStoredPassphrase(balanceId: string): string | undefined {
  return recall(balanceId)?.passphrase;
}

// ── sending to an X handle ─────────────────────────────────────────────────

export type CreateHandleClaimInput = {
  /** The account the money leaves. Its wallet signs. */
  address: string;
  amount: number;
  expiresInHours: number;
  /** With or without the @, in any case; the server decides what is valid. */
  handle: string;
};

export type CreateHandleClaimResult = {
  balanceId: string;
  /** Where to send them. No fragment: there is no key half to carry. */
  claimUrl: string;
  handle: string;
  txHash: string;
  network: Network | null;
};

/**
 * Send to an X handle.
 *
 * Separate from `createClaim` rather than a flag on it, because the two
 * results are genuinely different objects: this one has no passphrase and no
 * link key, and a nullable passphrase threaded through the send screen would
 * be a lie waiting to be rendered.
 */
export async function createHandleClaim({
  amount,
  expiresInHours,
  handle,
  address,
}: CreateHandleClaimInput): Promise<CreateHandleClaimResult> {
  const sender = getSenderLabel();

  const prepared = await call<{
    network?: Network;
    handle: string;
    xdr: string;
    networkPassphrase: string;
    expiresAt: string;
    amount: string;
  }>("/api/claims", {
    method: "POST",
    body: { amount, expiresInHours, handle, sender: address },
  });

  const signedXdr = await signWithWallet({
    xdr: prepared.xdr,
    networkPassphrase: prepared.networkPassphrase,
    address,
  });

  const sent = await call<{
    network?: Network;
    balanceId: string;
    code: string;
    txHash: string;
    expiresAt: string;
    amount: string;
  }>("/api/claims/submit", { method: "POST", body: { xdr: signedXdr } });

  remember({
    balanceId: sent.balanceId,
    amount: Number(sent.amount),
    passphrase: "",
    linkKey: "",
    handle: prepared.handle,
    senderLabel: sender,
    createdAt: new Date().toISOString(),
    expiresAt: sent.expiresAt,
    txHash: sent.txHash,
  });

  return {
    balanceId: sent.balanceId,
    claimUrl: buildClaimUrl(sent.balanceId, undefined, sender),
    handle: prepared.handle,
    txHash: sent.txHash,
    network: asNetwork(sent.network ?? prepared.network),
  };
}

export type XMe = { configured: boolean; username: string | null };

/** Who this browser has proved it is on X, if anyone. Never throws: a claim
 *  screen that cannot reach this endpoint should still render the money. */
export async function xMe(): Promise<XMe> {
  try {
    return await call<XMe>("/api/x/me");
  } catch {
    return { configured: false, username: null };
  }
}

export async function xSignOut(): Promise<void> {
  try {
    await call("/api/x/me", { method: "POST" });
  } catch {
    /* signing out is best-effort; the cookie expires on its own either way */
  }
}

/** Where to send the browser to prove a handle. A full navigation, not fetch:
 *  the whole point is that X's own screen is what the person sees. */
export function xLoginUrl(next: string): string {
  return `/api/x/login?next=${encodeURIComponent(next)}`;
}

export type XWaiting = {
  balanceId: string;
  amount: number;
  expiresAt: string | null;
};

/** Everything outstanding for the signed-in handle, read off the ledger. */
export async function xInbox(): Promise<{
  username: string;
  network: Network | null;
  claims: XWaiting[];
}> {
  const res = await call<{
    username: string;
    network?: Network;
    claims: { balanceId: string; amount: string; expiresAt: string | null }[];
  }>("/api/x/inbox");

  return {
    username: res.username,
    network: asNetwork(res.network),
    claims: res.claims.map((c) => ({
      balanceId: c.balanceId,
      amount: Number(c.amount),
      expiresAt: c.expiresAt,
    })),
  };
}

/**
 * Collect a claim addressed to the handle this browser has proved.
 *
 * No body: what authorises it is the session cookie, which is why there is
 * nothing here to get wrong or to forward to somebody else.
 */
export async function claimWithX(balanceId: string): Promise<ClaimFundsResult> {
  const result = await call<{
    recipientPublicKey: string;
    recipientSecret: string;
    amount: string;
    txHash: string;
  }>(`/api/claims/${encodeURIComponent(balanceId)}/claim-x`, { method: "POST" });

  settle(balanceId, "claimed", result.txHash);

  return {
    recipientPublicKey: result.recipientPublicKey,
    recipientSecret: result.recipientSecret,
    amount: Number(result.amount),
    txHash: result.txHash,
  };
}
