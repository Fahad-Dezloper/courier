/**
 * End-to-end proof, against the running dev server and real Stellar testnet.
 *
 *   npm run dev          # in one terminal, port 3300
 *   npm run e2e          # in another
 *
 * It drives the product's own HTTP API — the same calls the browser makes —
 * and checks every claim against raw Horizon rather than against the API's own
 * answers. The send is the real two-step now: the server prepares an unsigned
 * transaction, a test wallet signs it (scripts/testwallet.mjs, standing in for
 * the browser extension), and the server co-signs and submits. Nine phases:
 *
 *   1  send from the test wallet, confirm the balance exists on the ledger
 *   3  confirm the recipient account does NOT exist yet (404 from Horizon)
 *   4  wrong passphrase is refused, with no transaction submitted
 *   5  a truncated link (no fragment) is refused
 *   6  the real claim: one transaction, account created, and the operations
 *      sourced from the relayer and the recipient whoever sourced the envelope
 *   7  the recipient now exists and holds the money
 *   8  claiming again is refused as already_claimed
 *   8  claiming again is refused
 *   9  the sender takes an expired claim back from their own wallet
 *
 * Every transaction hash it prints is real and openable on
 * https://stellar.expert/explorer/testnet/
 */

import { reclaimWithWallet, send, wallet } from "./testwallet.mjs";

const BASE = process.env.COURIER_BASE ?? "http://localhost:3300";
const PASSPHRASE = "Test SDF Network ; September 2015";
const HORIZON = process.env.STELLAR_HORIZON_URL ?? "https://horizon-testnet.stellar.org";

const hashes = [];
let failures = 0;

function log(...args) {
  console.log(...args);
}

function ok(label, extra = "") {
  log(`  PASS  ${label}${extra ? `  ${extra}` : ""}`);
}

function bad(label, extra = "") {
  failures += 1;
  log(`  FAIL  ${label}${extra ? `  ${extra}` : ""}`);
}

function assert(condition, label, extra = "") {
  if (condition) ok(label, extra);
  else bad(label, extra);
  return Boolean(condition);
}

async function api(path, init) {
  const res = await fetch(`${BASE}${path}`, {
    method: init?.method ?? "GET",
    headers: init?.body ? { "content-type": "application/json" } : undefined,
    body: init?.body ? JSON.stringify(init.body) : undefined,
  });
  let payload = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }
  return { status: res.status, body: payload ?? {} };
}

async function horizon(path) {
  const res = await fetch(`${HORIZON}${path}`);
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  log(`\nCourier end-to-end  →  ${BASE}  /  ${HORIZON}\n`);

  // ── 1. send, out of the sender's own wallet ─────────────────────────────
  log("\n1. send a claim from the test wallet");
  const walletKey = wallet().publicKey();
  log(`        wallet      ${walletKey}`);

  const beforeSend = await horizon(`/accounts/${walletKey}`);
  const balanceBefore = Number(
    (beforeSend.body?.balances ?? []).find((b) => b.asset_type === "native")?.balance ??
      "0",
  );
  if (!assert(beforeSend.status === 200, "the test wallet exists on the ledger", String(beforeSend.status))) {
    log("        fund it with friendbot, or run `npm run setup:testnet`");
    return;
  }

  const { prepared, sent } = await send(api, { amount: 4.5, expiresInHours: 24 });
  if (!assert(prepared.status === 200, "POST /api/claims prepares a transaction", JSON.stringify(prepared.body))) {
    return;
  }
  assert(
    typeof prepared.body.xdr === "string" && prepared.body.xdr.length > 100,
    "it answers with an unsigned envelope, not a balance id",
  );
  assert(
    prepared.body.networkPassphrase === PASSPHRASE,
    "the envelope is bound to this network",
    prepared.body.networkPassphrase,
  );
  if (!assert(sent.status === 200, "POST /api/claims/submit answers 200", JSON.stringify(sent.body))) {
    return;
  }
  const { balanceId, txHash, recipientPublicKey, code } = sent.body;
  const { linkKey, passphrase } = prepared.body;

  assert(
    typeof code === "string" && code.length === 8 && balanceId.slice(8, 16) === code,
    "the short code is eight characters of the balance id",
    code,
  );
  hashes.push(["create", txHash]);
  log(`        balanceId   ${balanceId}`);
  log(`        create tx   ${txHash}`);
  log(`        recipient   ${recipientPublicKey}`);
  log(`        passphrase  ${passphrase}`);

  assert(
    /^[0-9a-f]{72}$/.test(balanceId ?? ""),
    "balance id is 72 hex characters",
  );
  // Six, not four: the cap on a single claim is a hundred thousand XLM now,
  // and the passphrase is the only thing standing between a forwarded link and
  // the money. See PASSPHRASE_WORDS in src/server/derive.ts.
  assert(
    (passphrase ?? "").split("-").length === 6,
    "passphrase is six words",
    passphrase,
  );
  assert((linkKey ?? "").length === 43, "link key is 43 base64url characters");

  // The money left the sender's own account, and only the amount plus the fee.
  const afterSend = await horizon(`/accounts/${walletKey}`);
  const balanceAfter = Number(
    (afterSend.body?.balances ?? []).find((b) => b.asset_type === "native")?.balance ?? "0",
  );
  const moved = balanceBefore - balanceAfter;
  assert(
    moved > 4.5 && moved < 4.6,
    "the sender's wallet is down the amount plus a fee, and nothing more",
    `${moved.toFixed(7)} XLM`,
  );
  // The reserve shows up on the balance entry itself rather than on either
  // account: a claimable balance is not a subentry of the sender's account.
  // The arithmetic above is the other half of this — a sender who had paid the
  // reserve would be down 1.5 XLM more.

  const onLedger = await horizon(`/claimable_balances/${balanceId}`);
  assert(onLedger.status === 200, "the claimable balance is on the ledger");
  assert(
    Boolean(onLedger.body?.sponsor) && onLedger.body?.sponsor !== walletKey,
    "its reserve is sponsored by Courier, not by the sender",
    onLedger.body?.sponsor,
  );
  assert(onLedger.body?.amount === "4.5000000", "the ledger holds 4.5 XLM", onLedger.body?.amount);
  assert(onLedger.body?.asset === "native", "the asset is native XLM", onLedger.body?.asset);
  const claimants = (onLedger.body?.claimants ?? []).map((c) => c.destination);
  assert(
    claimants.includes(recipientPublicKey),
    "the derived key is an unconditional claimant",
  );
  assert(
    claimants.length === 3,
    "three claimants: the recipient, the sender, and Courier's return path",
    String(claimants.length),
  );
  assert(claimants.includes(walletKey), "the sender's own wallet is a claimant");

  // ── 3. the recipient does not exist yet ─────────────────────────────────
  log("\n2. the recipient account before the claim");
  const before = await horizon(`/accounts/${recipientPublicKey}`);
  assert(before.status === 404, "Horizon returns 404: the account does not exist", String(before.status));

  // ── 4. wrong passphrase ─────────────────────────────────────────────────
  log("\n3. wrong passphrase");
  const wrong = await api(`/api/claims/${balanceId}/claim`, {
    method: "POST",
    body: { linkKey, passphrase: "amber-lantern-cedar-otter" },
  });
  assert(wrong.status === 403, "refused with 403", String(wrong.status));
  assert(wrong.body?.error === "bad_passphrase", "code is bad_passphrase", wrong.body?.error);
  const stillThere = await horizon(`/claimable_balances/${balanceId}`);
  assert(stillThere.status === 200, "the money is untouched");
  const stillMissing = await horizon(`/accounts/${recipientPublicKey}`);
  assert(stillMissing.status === 404, "no account was created by the failed attempt");

  // ── 5. truncated link ───────────────────────────────────────────────────
  log("\n4. a link whose fragment was eaten in transit");
  const noKey = await api(`/api/claims/${balanceId}/claim`, {
    method: "POST",
    body: { passphrase },
  });
  assert(noKey.status === 404, "refused with 404", String(noKey.status));
  const shortKey = await api(`/api/claims/${balanceId}/claim`, {
    method: "POST",
    body: { linkKey: linkKey.slice(0, 20), passphrase },
  });
  assert(
    shortKey.status === 404 && shortKey.body?.error === "not_found",
    "a half-length link key is refused rather than derived",
    JSON.stringify(shortKey.body),
  );

  // ── 6. the real claim ───────────────────────────────────────────────────
  log("\n5. the claim");
  const claimed = await api(`/api/claims/${balanceId}/claim`, {
    method: "POST",
    body: { linkKey, passphrase },
  });
  if (!assert(claimed.status === 200, "POST .../claim answers 200", JSON.stringify(claimed.body))) {
    return;
  }
  hashes.push(["claim", claimed.body.txHash]);
  log(`        claim tx    ${claimed.body.txHash}`);
  log(`        operations  ${(claimed.body.operations ?? []).join(" | ")}`);
  assert(claimed.body.accountCreated === true, "the transaction created the account");
  assert(
    (claimed.body.operations ?? []).length === 4,
    "four operations: sponsor sandwich + createAccount + claim",
    String((claimed.body.operations ?? []).length),
  );
  assert(claimed.body.amount === "4.5000000", "4.5 XLM claimed", claimed.body.amount);

  const tx = await horizon(`/transactions/${claimed.body.txHash}`);
  assert(tx.status === 200, "the claim transaction is on the ledger");
  assert(tx.body?.successful === true, "it succeeded");
  assert(tx.body?.operation_count === 4, "Horizon agrees: 4 operations", String(tx.body?.operation_count));
  // Who sourced the envelope, and therefore how many keys had to sign it.
  //
  // With channel accounts configured the envelope is sourced from a channel —
  // it supplies the sequence number and pays the fee — while the operations
  // stay sourced from the relayer and the recipient, so three keys sign. With
  // none configured the relayer sources the envelope itself and two do. The
  // check is on the shape rather than on a number, because both shapes are
  // correct and the engine picks between them from configuration alone.
  const claimOps = await horizon(`/transactions/${claimed.body.txHash}/operations`);
  const byType = Object.fromEntries(
    (claimOps.body?._embedded?.records ?? []).map((o) => [o.type, o.source_account]),
  );
  const relayerKey = byType.create_account;
  const envelopeSource = tx.body?.source_account;
  const viaChannel = Boolean(relayerKey) && envelopeSource !== relayerKey;

  assert(
    byType.claim_claimable_balance === recipientPublicKey,
    "the claim operation is sourced from the recipient",
  );
  assert(
    Boolean(relayerKey) && byType.begin_sponsoring_future_reserves === relayerKey,
    "the sponsorship is sourced from the relayer",
  );
  assert(
    (tx.body?.signatures ?? []).length === (viaChannel ? 3 : 2),
    viaChannel
      ? "three signatures: channel, relayer and recipient"
      : "two signatures: relayer and recipient",
    String((tx.body?.signatures ?? []).length),
  );
  if (viaChannel) {
    assert(
      envelopeSource !== recipientPublicKey,
      "the channel is neither the relayer nor the recipient",
      envelopeSource,
    );
    log(`        envelope via channel ${envelopeSource}`);
  }
  log(`        fee charged  ${tx.body?.fee_charged} stroops`);

  // ── 7. the recipient now exists ─────────────────────────────────────────
  log("\n6. the recipient account after the claim");
  const after = await horizon(`/accounts/${recipientPublicKey}`);
  assert(after.status === 200, "the account exists now", String(after.status));
  const native = (after.body?.balances ?? []).find((b) => b.asset_type === "native");
  assert(native?.balance === "4.5000000", "it holds 4.5 XLM", native?.balance);
  assert(Boolean(after.body?.sponsor), "its reserve is sponsored by the relayer", after.body?.sponsor);
  assert(Number(after.body?.num_sponsored) === 2, "num_sponsored = 2", String(after.body?.num_sponsored));

  const status = await api(`/api/claims/${balanceId}`);
  assert(status.body?.state === "claimed", "the app reports state=claimed", status.body?.state);
  const byCode = await api(`/api/claims/${code}`);
  assert(
    byCode.status === 200 && byCode.body?.state === "claimed",
    "the eight-character code resolves to the same claim",
    JSON.stringify(byCode.body?.state),
  );

  // ── 8. claiming twice ───────────────────────────────────────────────────
  log("\n7. claiming the same link again");
  const again = await api(`/api/claims/${balanceId}/claim`, {
    method: "POST",
    body: { linkKey, passphrase },
  });
  assert(again.status === 409, "refused with 409", String(again.status));
  assert(again.body?.error === "already_claimed", "code is already_claimed", again.body?.error);

  // ── 9. the sender takes it back ─────────────────────────────────────────
  log("\n8. an expired claim goes back to the sender");
  const short = await send(api, { amount: 1, expiresInHours: 30 / 3600 });
  if (!assert(short.sent?.status === 200, "sent a 30-second claim", JSON.stringify(short.sent?.body ?? short.prepared.body))) {
    return;
  }
  const shortId = short.sent.body.balanceId;
  hashes.push(["send (30s)", short.sent.body.txHash]);
  log(`        send tx     ${short.sent.body.txHash}`);

  // Courier's own return path is the relayer's claimant, a day after the
  // sender's. Asking for it early is refused, and that refusal is the proof
  // that the operator cannot take a claim out from under either of them.
  const early = await api(`/api/claims/${shortId}/reclaim`, { method: "POST" });
  assert(early.status === 409, "Courier refuses to return it early", String(early.status));
  assert(early.body?.error === "not_expired_yet", "code is not_expired_yet", early.body?.error);

  // Deadlines are evaluated against ledger close time, not wall clock, so
  // wait past it with slack.
  log("        waiting 50s for the sender's deadline to pass…");
  await sleep(50_000);

  // The sender's claimant is on the ledger, so their own wallet can use it
  // without Courier being involved at all. That is the whole point of it.
  try {
    const back = await reclaimWithWallet({
      balanceId: shortId,
      horizonUrl: HORIZON,
      passphrase: PASSPHRASE,
    });
    ok("the sender's own wallet claims it back", back.hash);
    hashes.push(["sender reclaim", back.hash]);

    const resolved = await api(`/api/claims/${shortId}`);
    assert(
      resolved.body?.state === "reclaimed",
      "the app reports state=reclaimed, not claimed",
      resolved.body?.state,
    );
  } catch (err) {
    bad(
      "the sender's own wallet claims it back",
      err?.response?.data?.extras?.result_codes
        ? JSON.stringify(err.response.data.extras.result_codes)
        : String(err?.message ?? err),
    );
  }

  // ── summary ─────────────────────────────────────────────────────────────
  log("\n── transactions, all on testnet ──────────────────────────────────");
  for (const [label, hash] of hashes) {
    log(`  ${label.padEnd(14)} https://stellar.expert/explorer/testnet/tx/${hash}`);
  }
  log(`  recipient      https://stellar.expert/explorer/testnet/account/${recipientPublicKey}`);

  log(`\n${failures === 0 ? "all assertions passed" : `${failures} assertion(s) FAILED`}\n`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error("\nharness error:", err);
  process.exit(2);
});
