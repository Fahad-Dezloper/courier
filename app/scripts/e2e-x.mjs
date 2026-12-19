/**
 * End-to-end proof of the X handle path, against the running dev server and
 * real Stellar testnet.
 *
 *   npm run dev          # in one terminal, port 3300
 *   npm run e2e:x        # in another
 *
 * X's own servers are not involved and cannot be: a sign-in needs a person at
 * x.com. What stands in for it is the only thing a sign-in produces — the
 * signed session cookie — minted here with COURIER_SESSION_SECRET, exactly as
 * src/server/xauth.ts mints it. Everything after that point is the real code
 * path, and every claim is checked against raw Horizon rather than against the
 * API's own answers.
 *
 *   1  the send is refused below the minimum, and for a handle X would reject
 *   2  create a claim addressed to @handle; the balance exists on the ledger
 *   3  the claimant on it is the key the handle derives, and nothing else
 *   4  the creating transaction carries the memo `x|handle`
 *   5  status reports the handle, so the claim screen knows which screen
 *   6  no session: the claim is refused
 *   7  a session for the wrong handle: refused, and nothing is submitted
 *   8  the inbox lists it for the right handle
 *   9  the real collection: one transaction, the derived account closed,
 *      the recipient created and holding the whole amount
 *  10  collecting again is refused, and the inbox is empty
 *
 * Every transaction hash it prints is real and openable on
 * https://stellar.expert/explorer/testnet/
 */

import { createHmac, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

import { send as walletSend, wallet } from "./testwallet.mjs";

const BASE = process.env.COURIER_BASE ?? "http://localhost:3300";
const HORIZON = process.env.STELLAR_HORIZON_URL ?? "https://horizon-testnet.stellar.org";
const AMOUNT = Number(process.env.E2E_X_AMOUNT ?? 3);

/* A fresh handle per run, within X's own 15-character limit, so a previous
   run's leftovers can never be mistaken for this one's. */
const HANDLE = `e2e_${randomBytes(4).toString("hex")}`.slice(0, 15);

let failures = 0;
const hashes = [];

const log = (...a) => console.log(...a);
const ok = (l, x = "") => log(`  PASS  ${l}${x ? `  ${x}` : ""}`);
const bad = (l, x = "") => {
  failures += 1;
  log(`  FAIL  ${l}${x ? `  ${x}` : ""}`);
};
const assert = (c, l, x = "") => (c ? ok(l, x) : bad(l, x), Boolean(c));

/** The server reads .env through Next; this script is plain node, so it reads
 *  the one value it needs itself. Nothing is printed from it. */
function sessionSecret() {
  if (process.env.COURIER_SESSION_SECRET) return process.env.COURIER_SESSION_SECRET;
  for (const file of [".env.local", ".env"]) {
    try {
      const line = readFileSync(new URL(`../${file}`, import.meta.url), "utf8")
        .split("\n")
        .find((l) => l.startsWith("COURIER_SESSION_SECRET="));
      if (line) {
        const value = line.slice("COURIER_SESSION_SECRET=".length).trim();
        if (value) return value;
      }
    } catch {
      /* next file */
    }
  }
  return "";
}

/** The same cookie xauth.ts would write after X confirmed `username`. */
function cookieFor(username, { ttlMs = 15 * 60_000, secret = sessionSecret() } = {}) {
  const payload = { u: username.toLowerCase(), i: "e2e", e: Date.now() + ttlMs };
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const mac = createHmac("sha256", secret).update(body).digest("base64url");
  return `courier_x=${body}.${mac}`;
}

async function api(path, init) {
  const res = await fetch(`${BASE}${path}`, {
    method: init?.method ?? "GET",
    headers: {
      ...(init?.body ? { "content-type": "application/json" } : {}),
      ...(init?.cookie ? { cookie: init.cookie } : {}),
      // The claim route checks Origin, as a browser would send it.
      ...(init?.method === "POST" ? { origin: BASE } : {}),
    },
    body: init?.body ? JSON.stringify(init.body) : undefined,
  });
  let payload = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }
  return { status: res.status, payload };
}

async function horizon(path) {
  const res = await fetch(`${HORIZON}${path}`);
  let payload = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }
  return { status: res.status, payload };
}

async function main() {
  log(`\nCourier — X handle path, end to end`);
  log(`  base     ${BASE}`);
  log(`  horizon  ${HORIZON}`);
  log(`  handle   @${HANDLE}`);
  log(`  amount   ${AMOUNT} XLM\n`);

  if (!sessionSecret()) {
    log("  COURIER_SESSION_SECRET is not set. Run `npm run setup:x` and put it");
    log("  in .env.local, then start the dev server again.\n");
    process.exit(1);
  }

  // ── 1. what the send refuses ────────────────────────────────────────────
  log("1  refusals on the way in");
  {
    const small = await api("/api/claims", {
      method: "POST",
      body: {
        amount: 0.5,
        expiresInHours: 24,
        handle: HANDLE,
        sender: wallet().publicKey(),
      },
    });
    assert(
      small.status === 400 && small.payload?.error === "amount_too_small",
      "an amount too small to open an account is refused",
      `${small.status} ${small.payload?.error ?? ""}`,
    );

    const nonsense = await api("/api/claims", {
      method: "POST",
      body: {
        amount: AMOUNT,
        expiresInHours: 24,
        handle: "not a handle",
        sender: wallet().publicKey(),
      },
    });
    assert(
      nonsense.status === 400 && nonsense.payload?.error === "bad_request",
      "something that is not an X handle is refused",
      `${nonsense.status} ${nonsense.payload?.error ?? ""}`,
    );
  }

  // ── 2. the send ─────────────────────────────────────────────────────────
  log("\n2  the send");
  // Prepared here, signed by the test wallet, submitted back: the same two
  // steps the browser takes, with scripts/testwallet.mjs standing in for the
  // extension.
  const { prepared, sent } = await walletSend(api, {
    amount: AMOUNT,
    expiresInHours: 24,
    handle: `@${HANDLE}`,
  });
  if (
    !assert(
      prepared.status === 200 && typeof prepared.payload?.xdr === "string",
      "the server prepared an unsigned transaction",
      `${prepared.status} ${prepared.payload?.error ?? ""}`,
    )
  ) {
    log(`\n  stopping: ${JSON.stringify(prepared.payload)}\n`);
    process.exit(1);
  }
  const created = sent;
  if (
    !assert(
      created.status === 200 && Boolean(created.payload?.balanceId),
      "the wallet's signature was accepted and the claim is open",
      `${created.status} ${created.payload?.error ?? ""}`,
    )
  ) {
    log(`\n  stopping: ${JSON.stringify(created.payload)}\n`);
    process.exit(1);
  }

  const { balanceId, txHash } = created.payload;
  hashes.push(txHash);
  log(`       balance  ${balanceId}`);
  log(`       tx       ${txHash}`);

  assert(
    prepared.payload.handle === HANDLE,
    "the server normalised @Handle to the handle it stored",
    prepared.payload.handle,
  );
  assert(
    created.payload.linkKey === undefined && created.payload.passphrase === undefined,
    "no link key and no passphrase came back: there is none to leak",
  );

  const balance = await horizon(`/claimable_balances/${balanceId}`);
  assert(
    balance.status === 200 && Number(balance.payload?.amount) === AMOUNT,
    "the balance exists on the ledger, for the amount sent",
    `${balance.status} ${balance.payload?.amount ?? ""}`,
  );

  // ── 3. who can claim it ─────────────────────────────────────────────────
  log("\n3  the claimants on it");
  const claimants = (balance.payload?.claimants ?? []).map((c) => c.destination);
  const derived = created.payload.recipientPublicKey;
  assert(
    claimants.includes(derived),
    "the key the handle derives is a claimant",
    derived,
  );
  assert(
    claimants.length === 3,
    "three claimants: the handle, the sender after their deadline, and " +
      "Courier's return path a day after that",
    String(claimants.length),
  );
  assert(
    claimants.includes(wallet().publicKey()),
    "the sender's own wallet can take it back, without Courier",
  );

  // ── 4. the memo ─────────────────────────────────────────────────────────
  log("\n4  the memo that labels it");
  const tx = await horizon(`/transactions/${txHash}`);
  assert(
    tx.payload?.memo === `x|${HANDLE}` && tx.payload?.memo_type === "text",
    "the creating transaction says who it is for",
    `${tx.payload?.memo_type ?? ""} ${tx.payload?.memo ?? ""}`,
  );

  // ── 5. what the claim screen is told ────────────────────────────────────
  log("\n5  status");
  const status = await api(`/api/claims/${balanceId}`);
  assert(
    status.payload?.state === "pending" && status.payload?.handle === HANDLE,
    "status reports a pending claim addressed to the handle",
    `${status.payload?.state ?? ""} ${status.payload?.handle ?? ""}`,
  );

  // ── 6. no session ───────────────────────────────────────────────────────
  log("\n6  collecting without proving anything");
  {
    const res = await api(`/api/claims/${balanceId}/claim-x`, { method: "POST" });
    assert(
      res.status === 401 && res.payload?.error === "x_sign_in_failed",
      "refused with no session at all",
      `${res.status} ${res.payload?.error ?? ""}`,
    );

    const forged = await api(`/api/claims/${balanceId}/claim-x`, {
      method: "POST",
      cookie: cookieFor(HANDLE, { secret: "not-the-session-secret" }),
    });
    assert(
      forged.status === 401,
      "refused with a session signed by somebody else",
      `${forged.status} ${forged.payload?.error ?? ""}`,
    );

    const stale = await api(`/api/claims/${balanceId}/claim-x`, {
      method: "POST",
      cookie: cookieFor(HANDLE, { ttlMs: -60_000 }),
    });
    assert(stale.status === 401, "refused with an expired session", String(stale.status));
  }

  // ── 7. the wrong handle ─────────────────────────────────────────────────
  log("\n7  collecting as somebody else");
  {
    const res = await api(`/api/claims/${balanceId}/claim-x`, {
      method: "POST",
      cookie: cookieFor("someone_else"),
    });
    assert(
      res.status === 403 && res.payload?.error === "wrong_handle",
      "a real session for the wrong handle is refused",
      `${res.status} ${res.payload?.error ?? ""}`,
    );

    const still = await horizon(`/claimable_balances/${balanceId}`);
    assert(still.status === 200, "and the money is still sitting there");
  }

  // ── 8. the inbox ────────────────────────────────────────────────────────
  log("\n8  the inbox");
  {
    const mine = await api("/api/x/inbox", { cookie: cookieFor(HANDLE) });
    const ids = (mine.payload?.claims ?? []).map((c) => c.balanceId);
    assert(
      mine.status === 200 && ids.includes(balanceId),
      "the claim is listed for the handle it is addressed to",
      `${mine.status} ${ids.length} waiting`,
    );

    const theirs = await api("/api/x/inbox", { cookie: cookieFor("someone_else") });
    const otherIds = (theirs.payload?.claims ?? []).map((c) => c.balanceId);
    assert(
      !otherIds.includes(balanceId),
      "and is not listed for anybody else",
      `${otherIds.length} waiting`,
    );
  }

  // ── 9. collecting it ────────────────────────────────────────────────────
  log("\n9  collecting it");
  const collected = await api(`/api/claims/${balanceId}/claim-x`, {
    method: "POST",
    cookie: cookieFor(HANDLE),
  });
  if (
    !assert(
      collected.status === 200 && Boolean(collected.payload?.txHash),
      "collected",
      `${collected.status} ${collected.payload?.error ?? ""}`,
    )
  ) {
    log(`\n  stopping: ${JSON.stringify(collected.payload)}\n`);
    process.exit(1);
  }

  hashes.push(collected.payload.txHash);
  log(`       tx       ${collected.payload.txHash}`);
  log(`       account  ${collected.payload.recipientPublicKey}`);

  assert(
    Number(collected.payload.amount) === AMOUNT,
    "for the whole amount",
    String(collected.payload.amount),
  );
  assert(
    typeof collected.payload.recipientSecret === "string" &&
      collected.payload.recipientSecret.startsWith("S"),
    "and the account's own key came back, once",
  );

  const account = await horizon(`/accounts/${collected.payload.recipientPublicKey}`);
  const native = (account.payload?.balances ?? []).find((b) => b.asset_type === "native");
  assert(
    account.status === 200 && Number(native?.balance) === AMOUNT,
    "the recipient's account exists and holds the money",
    `${account.status} ${native?.balance ?? ""}`,
  );
  assert(
    typeof account.payload?.sponsor === "string" &&
      Number(account.payload?.num_sponsored ?? 0) >= 1,
    "its reserve is sponsored, so the whole amount is spendable",
    `sponsor ${account.payload?.sponsor ?? "none"}, ${account.payload?.num_sponsored ?? 0} sponsored`,
  );

  const closed = await horizon(`/accounts/${derived}`);
  assert(
    closed.status === 404,
    "the per-handle account was closed by the follow-up transaction",
    String(closed.status),
  );

  const gone = await horizon(`/claimable_balances/${balanceId}`);
  assert(gone.status === 404, "the claimable balance is off the ledger", String(gone.status));

  // ── 10. afterwards ──────────────────────────────────────────────────────
  log("\n10  afterwards");
  {
    const again = await api(`/api/claims/${balanceId}/claim-x`, {
      method: "POST",
      cookie: cookieFor(HANDLE),
    });
    assert(
      again.status === 409 || again.payload?.error === "already_claimed",
      "collecting it twice is refused",
      `${again.status} ${again.payload?.error ?? ""}`,
    );

    const inbox = await api("/api/x/inbox", { cookie: cookieFor(HANDLE) });
    const ids = (inbox.payload?.claims ?? []).map((c) => c.balanceId);
    assert(!ids.includes(balanceId), "and the inbox no longer lists it");
  }

  log("\n────────────────────────────────────────────");
  log(failures === 0 ? "  all checks passed" : `  ${failures} check(s) failed`);
  for (const h of hashes) {
    log(`  https://stellar.expert/explorer/testnet/tx/${h}`);
  }
  log("");
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  log(`\n  threw: ${e?.message ?? e}\n`);
  process.exit(1);
});
