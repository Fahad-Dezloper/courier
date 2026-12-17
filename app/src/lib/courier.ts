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
import { SITE_ORIGIN } from "./site";

export type { CourierErrorCode };

// ── types (unchanged from the mock) ─────────────────────────────────────────

export type ClaimState = "pending" | "claimed" | "reclaimed" | "missing";

export type CreateClaimInput = {
  /** Amount in XLM, as a decimal number. Which network's XLM is the server's
   *  business: it answers with it on the claim-status read. */
  amount: number;
  /** How long the sender's funds stay locked before they can take them back. */
  expiresInHours: number;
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
export function readFragment(): { linkKey: string | null; from: string | null } {
  if (typeof window === "undefined") return { linkKey: null, from: null };
  try {
    const raw = window.location.hash.replace(/^#/, "");
    if (!raw) return { linkKey: null, from: null };
    const params = new URLSearchParams(raw);
    const k = params.get("k");
    return {
      linkKey: k && k.trim() ? k.trim() : null,
      from: params.get("from"),
    };
  } catch {
    return { linkKey: null, from: null };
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
  const base = `${origin}/claim/${balanceId}`;
  if (!linkKey) return base;
  const frag = new URLSearchParams({ k: linkKey });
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

export async function createClaim({
  amount,
  expiresInHours,
}: CreateClaimInput): Promise<CreateClaimResult> {
  const sender = getSenderLabel();

  const created = await call<{
    network?: Network;
    balanceId: string;
    linkKey: string;
    passphrase: string;
    txHash: string;
    expiresAt: string;
    amount: string;
  }>("/api/claims", {
    method: "POST",
    body: { amount, expiresInHours },
  });

  const claimUrl = buildClaimUrl(created.balanceId, created.linkKey, sender);

  // The sender's own copy. This is the only record of either half of the key
  // anywhere — the server deliberately keeps none — so a sender who clears
  // this browser can no longer re-send the link, only wait for the claim to
  // expire and reclaim it.
  remember({
    balanceId: created.balanceId,
    amount: Number(created.amount),
    passphrase: created.passphrase,
    linkKey: created.linkKey,
    senderLabel: sender,
    createdAt: new Date().toISOString(),
    expiresAt: created.expiresAt,
    txHash: created.txHash,
  });

  return {
    balanceId: created.balanceId,
    claimUrl,
    passphrase: created.passphrase,
    txHash: created.txHash,
    // Same guard as the status path: the two known words or nothing.
    network: asNetwork(created.network),
  };
}

export async function claimFunds({
  balanceId,
  passphrase,
}: ClaimFundsInput): Promise<ClaimFundsResult> {
  const { linkKey } = readFragment();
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
    body: { linkKey, passphrase },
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
    { method: "POST" },
  );
  settle(balanceId, "reclaimed", result.txHash);
  return result;
}

export async function getClaimStatus({
  balanceId,
}: GetClaimStatusInput): Promise<GetClaimStatusResult> {
  const { linkKey, from } = readFragment();

  // A link whose fragment did not survive the trip cannot be claimed no matter
  // what the ledger says, and "this link does not lead anywhere" is the screen
  // that tells a recipient the truth about it.
  if (typeof window !== "undefined" && !linkKey) {
    return {
      state: "missing",
      amount: 0,
      expiresAt: new Date(0).toISOString(),
      senderLabel: from ?? "",
      // Never asked the server, so nothing is known about the network either.
      network: null,
    };
  }

  const status = await call<{
    state: ClaimState;
    amount: string;
    expiresAt: string | null;
    network?: Network;
  }>(`/api/claims/${encodeURIComponent(balanceId)}`);

  if (status.state === "claimed" || status.state === "reclaimed") {
    settle(balanceId, status.state);
  }

  return {
    state: status.state,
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
  passphrase: string;
  linkKey: string;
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
