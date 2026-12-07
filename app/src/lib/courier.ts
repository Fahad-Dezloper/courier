/**
 * courier.ts — the single integration boundary between the UI and the
 * Stellar engine.
 *
 * The UI imports ONLY the four functions below. This file is currently a
 * mock backed by localStorage (with an in-memory fallback) so the whole
 * product can be exercised, including every error state, before the real
 * engine lands.
 *
 * To swap in the real implementation: replace the bodies of createClaim,
 * claimFunds, reclaim and getClaimStatus with calls into the Stellar
 * engine (claimable balances + a predicate on the passphrase hash).
 * Keep the signatures, the CourierError codes and the `mock` export (it
 * can become a no-op). No UI file needs to change.
 */

// ── types ────────────────────────────────────────────────────────────

export type ClaimState = "pending" | "claimed" | "reclaimed" | "missing";

export type CreateClaimInput = {
  /** Amount in USDC, as a decimal number. */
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
};

export type ClaimFundsInput = {
  balanceId: string;
  passphrase: string;
};

export type ClaimFundsResult = {
  recipientPublicKey: string;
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
};

/** Everything the UI knows how to render differently. */
export type CourierErrorCode =
  | "not_found"
  | "bad_passphrase"
  | "already_claimed"
  | "already_reclaimed"
  | "expired"
  | "not_expired_yet"
  | "network";

export class CourierError extends Error {
  code: CourierErrorCode;
  constructor(code: CourierErrorCode, message?: string) {
    super(message ?? code);
    this.name = "CourierError";
    this.code = code;
  }
}

// ── local record shape (mock only) ──────────────────────────────────

type Record = {
  balanceId: string;
  amount: number;
  passphrase: string;
  senderLabel: string;
  createdAt: string;
  expiresAt: string;
  state: ClaimState;
  /** funding tx */
  txHash: string;
  /** claim / reclaim tx */
  settleTxHash?: string;
  recipientPublicKey?: string;
};

const STORE_KEY = "courier.claims.v1";
const SENDER_KEY = "courier.sender.v1";
const DEFAULT_SENDER = "Fahad";

// ── storage: localStorage when it works, memory when it does not ────
// localStorage throws outright in some private-browsing modes, so every
// access is wrapped.

let memory: Record[] | null = null;

function readStore(): Record[] {
  if (memory) return memory;
  let parsed: Record[] = [];
  try {
    const raw = window.localStorage.getItem(STORE_KEY);
    if (raw) {
      const value = JSON.parse(raw);
      if (Array.isArray(value)) parsed = value as Record[];
    }
  } catch {
    // private window, blocked site data, or corrupt JSON — fall back to memory
  }
  memory = parsed;
  return memory;
}

function writeStore(records: Record[]): void {
  memory = records;
  try {
    window.localStorage.setItem(STORE_KEY, JSON.stringify(records));
  } catch {
    // memory copy is still authoritative for this tab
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

// ── helpers ─────────────────────────────────────────────────────────

const WORDS_A = [
  "amber",
  "copper",
  "linen",
  "olive",
  "harbor",
  "cedar",
  "ivory",
  "quartz",
  "cobalt",
  "saffron",
];

const WORDS_B = [
  "lantern",
  "postcard",
  "anchor",
  "satchel",
  "compass",
  "ledger",
  "meadow",
  "kettle",
  "otter",
  "willow",
];

function randomInt(max: number): number {
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return buf[0] % max;
  }
  return Math.floor(Math.random() * max);
}

function hex(length: number): string {
  let out = "";
  const chars = "0123456789abcdef";
  for (let i = 0; i < length; i += 1) out += chars[randomInt(16)];
  return out;
}

function makePassphrase(): string {
  const a = WORDS_A[randomInt(WORDS_A.length)];
  const b = WORDS_B[randomInt(WORDS_B.length)];
  const n = 10 + randomInt(90);
  return `${a}-${b}-${n}`;
}

/**
 * Stellar claimable balance ids are 72 hex characters beginning with the
 * 8-character type prefix. Generating the real shape now means the claim
 * URL does not change when the engine is wired in.
 */
function makeBalanceId(): string {
  return `00000000${hex(64)}`;
}

function makeTxHash(): string {
  return hex(64);
}

function makePublicKey(): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let out = "G";
  for (let i = 0; i < 55; i += 1) out += alphabet[randomInt(alphabet.length)];
  return out;
}

function normalisePassphrase(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, "-");
}

function isExpired(record: Record): boolean {
  return Date.parse(record.expiresAt) <= Date.now();
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** Realistic, slightly variable network latency. */
function latency(base = 650): Promise<void> {
  return delay(base + randomInt(450));
}

// ── forced failures, for exercising the UI ──────────────────────────

const FORCE_KEY = "courier.forceError.v1";

/** Kept in storage, not just in a module variable, so it survives a route
 *  change, a reload and a development hot-reload. */
function forcedError(): CourierErrorCode | null {
  try {
    return (window.localStorage.getItem(FORCE_KEY) as CourierErrorCode) || null;
  } catch {
    return null;
  }
}

function throwIfForced(): void {
  const code = forcedError();
  if (code) throw new CourierError(code);
}

/**
 * Pre-seeded ids so every claim-screen state has a URL you can just open.
 * These are real records in the store, created on first access.
 */
export const DEMO = {
  waiting: "demo-waiting",
  claimed: "demo-claimed",
  expired: "demo-expired",
  returned: "demo-returned",
  missing: "demo-missing-link",
  /** The passphrase that unlocks every demo link. */
  passphrase: "amber-lantern-24",
} as const;

function hours(n: number): string {
  return new Date(Date.now() + n * 3600_000).toISOString();
}

function seedDemos(): void {
  const records = readStore();
  const have = new Set(records.map((r) => r.balanceId));
  const seeds: Record[] = [];

  const base = {
    passphrase: DEMO.passphrase,
    senderLabel: "Priya",
    createdAt: new Date(Date.now() - 7200_000).toISOString(),
    txHash: makeTxHash(),
  };

  if (!have.has(DEMO.waiting)) {
    seeds.push({
      ...base,
      balanceId: DEMO.waiting,
      amount: 25,
      expiresAt: hours(46),
      state: "pending",
    });
  }
  if (!have.has(DEMO.claimed)) {
    seeds.push({
      ...base,
      balanceId: DEMO.claimed,
      amount: 40,
      expiresAt: hours(20),
      state: "claimed",
      settleTxHash: makeTxHash(),
      recipientPublicKey: makePublicKey(),
    });
  }
  if (!have.has(DEMO.expired)) {
    seeds.push({
      ...base,
      balanceId: DEMO.expired,
      amount: 12.5,
      expiresAt: hours(-3),
      state: "pending",
    });
  }
  if (!have.has(DEMO.returned)) {
    seeds.push({
      ...base,
      balanceId: DEMO.returned,
      amount: 60,
      expiresAt: hours(-30),
      state: "reclaimed",
      settleTxHash: makeTxHash(),
    });
  }

  if (seeds.length) writeStore([...records, ...seeds]);
}

/**
 * Mock-only controls. The real implementation can export this as a set of
 * no-ops; nothing in the UI's happy path depends on it.
 */
export const mock = {
  /**
   * Make every call to the four functions fail with `code` until it is set
   * back to null. Sticky rather than one-shot, because React's development
   * double-invoke would otherwise swallow a single-use failure.
   */
  forceError(code: CourierErrorCode | null) {
    try {
      if (code) window.localStorage.setItem(FORCE_KEY, code);
      else window.localStorage.removeItem(FORCE_KEY);
    } catch {
      /* ignore */
    }
  },
  isForcingError(): CourierErrorCode | null {
    return forcedError();
  },
  /** Create the demo links listed in DEMO, if they are not already there. */
  seed: seedDemos,
  /** Drop an already-expired link into the sender's own list, so the
   *  Reclaim path can be exercised without waiting a day. */
  addExpiredSentLink(amount = 30) {
    const record: Record = {
      balanceId: makeBalanceId(),
      amount,
      passphrase: makePassphrase(),
      senderLabel: getSenderLabel(),
      createdAt: new Date(Date.now() - 4 * 86_400_000).toISOString(),
      expiresAt: hours(-5),
      state: "pending",
      txHash: makeTxHash(),
    };
    writeStore([record, ...readStore()]);
  },
  /** Forget every link in this browser. */
  reset() {
    writeStore([]);
  },
  isMock: true as const,
};

// ── the four functions the UI uses ──────────────────────────────────

export async function createClaim({
  amount,
  expiresInHours,
}: CreateClaimInput): Promise<CreateClaimResult> {
  await latency();
  throwIfForced();

  const balanceId = makeBalanceId();
  const passphrase = makePassphrase();
  const txHash = makeTxHash();

  const record: Record = {
    balanceId,
    amount,
    passphrase,
    senderLabel: getSenderLabel(),
    createdAt: new Date().toISOString(),
    expiresAt: hours(expiresInHours),
    state: "pending",
    txHash,
  };

  writeStore([record, ...readStore()]);

  return { balanceId, claimUrl: buildClaimUrl(balanceId), passphrase, txHash };
}

export async function claimFunds({
  balanceId,
  passphrase,
}: ClaimFundsInput): Promise<ClaimFundsResult> {
  await latency(850);
  throwIfForced();

  const records = readStore();
  const record = records.find((r) => r.balanceId === balanceId);

  if (!record) throw new CourierError("not_found");
  if (record.state === "claimed") throw new CourierError("already_claimed");
  if (record.state === "reclaimed") throw new CourierError("already_reclaimed");
  if (isExpired(record)) throw new CourierError("expired");

  if (normalisePassphrase(passphrase) !== normalisePassphrase(record.passphrase)) {
    throw new CourierError("bad_passphrase");
  }

  const recipientPublicKey = makePublicKey();
  const txHash = makeTxHash();

  record.state = "claimed";
  record.settleTxHash = txHash;
  record.recipientPublicKey = recipientPublicKey;
  writeStore(records);

  return { recipientPublicKey, amount: record.amount, txHash };
}

export async function reclaim({ balanceId }: ReclaimInput): Promise<ReclaimResult> {
  await latency();
  throwIfForced();

  const records = readStore();
  const record = records.find((r) => r.balanceId === balanceId);

  if (!record) throw new CourierError("not_found");
  if (record.state === "claimed") throw new CourierError("already_claimed");
  if (record.state === "reclaimed") throw new CourierError("already_reclaimed");
  if (!isExpired(record)) throw new CourierError("not_expired_yet");

  const txHash = makeTxHash();
  record.state = "reclaimed";
  record.settleTxHash = txHash;
  writeStore(records);

  return { txHash };
}

export async function getClaimStatus({
  balanceId,
}: GetClaimStatusInput): Promise<GetClaimStatusResult> {
  await latency(400);
  throwIfForced();

  seedDemos();

  const record = readStore().find((r) => r.balanceId === balanceId);

  if (!record) {
    return {
      state: "missing",
      amount: 0,
      expiresAt: new Date(0).toISOString(),
      senderLabel: "",
    };
  }

  return {
    state: record.state,
    amount: record.amount,
    expiresAt: record.expiresAt,
    senderLabel: record.senderLabel,
  };
}

// ── read helpers the Send screen uses (no Stellar logic) ────────────

export type SentLink = {
  balanceId: string;
  amount: number;
  passphrase: string;
  claimUrl: string;
  createdAt: string;
  expiresAt: string;
  /** What the sender's list shows. */
  status: "waiting" | "claimed" | "returned" | "expired";
  settleTxHash?: string;
  txHash: string;
};

export function buildClaimUrl(balanceId: string): string {
  const origin =
    typeof window !== "undefined" && window.location
      ? window.location.origin
      : "https://courier.cash";
  return `${origin}/claim/${balanceId}`;
}

/** Links created in this browser, newest first. Mock-only convenience. */
export function listSentLinks(): SentLink[] {
  return readStore()
    .filter((r) => !r.balanceId.startsWith("demo-"))
    .map<SentLink>((r) => ({
      balanceId: r.balanceId,
      amount: r.amount,
      passphrase: r.passphrase,
      claimUrl: buildClaimUrl(r.balanceId),
      createdAt: r.createdAt,
      expiresAt: r.expiresAt,
      status:
        r.state === "claimed"
          ? "claimed"
          : r.state === "reclaimed"
            ? "returned"
            : isExpired(r)
              ? "expired"
              : "waiting",
      settleTxHash: r.settleTxHash,
      txHash: r.txHash,
    }))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

/** The passphrase, for the sender's own list only. Mock-only. */
export function getStoredPassphrase(balanceId: string): string | undefined {
  return readStore().find((r) => r.balanceId === balanceId)?.passphrase;
}
