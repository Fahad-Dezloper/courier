/**
 * The browser wallet, played by a script.
 *
 * Courier sends from the sender's own account now: the server builds an
 * unsigned transaction, a wallet extension signs it, and the server co-signs
 * and submits. There is no extension in a terminal, so this module is the
 * part a wallet would play — it holds one testnet key, signs what the server
 * prepared, and posts it back.
 *
 * It exists only for `npm run e2e` and `npm run e2e:x`. Nothing here is
 * imported by the app, and the key it reads is written by
 * `npm run setup:testnet` under a name the app never looks up
 * (`COURIER_E2E_WALLET_SECRET`), so there is no path by which a key this
 * script can sign with becomes a key the server can spend from.
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair, TransactionBuilder } from "@stellar/stellar-sdk";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function env(name) {
  try {
    const text = readFileSync(resolve(ROOT, ".env"), "utf8");
    for (const line of text.split("\n")) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
      if (m && m[1] === name) return m[2].trim().replace(/^["']|["']$/g, "");
    }
  } catch {
    /* no .env: fall through to the process environment */
  }
  return process.env[name] ?? "";
}

/** The test wallet's keypair, or a readable complaint. */
export function wallet() {
  const secret = env("COURIER_E2E_WALLET_SECRET");
  if (!secret) {
    throw new Error(
      "COURIER_E2E_WALLET_SECRET is not set. Run `npm run setup:testnet` " +
        "(it writes one), or put a funded testnet secret in app/.env under " +
        "that name.",
    );
  }
  return Keypair.fromSecret(secret);
}

/** Sign a prepared envelope exactly as a wallet extension would. */
export function sign(xdr, networkPassphrase, keypair = wallet()) {
  const tx = TransactionBuilder.fromXDR(xdr, networkPassphrase);
  tx.sign(keypair);
  return tx.toXDR();
}

/**
 * The whole send, as the browser does it: prepare, sign, submit.
 *
 * `api` is the caller's own HTTP helper, so failures are reported in the
 * harness's own voice rather than thrown from here.
 */
export async function send(api, { amount, expiresInHours, handle }) {
  const keypair = wallet();
  // The two harnesses name the parsed response differently (`body` and
  // `payload`). Read either, so this works with both.
  const read = (res) => res.body ?? res.payload ?? {};

  const prepared = await api("/api/claims", {
    method: "POST",
    body: {
      amount,
      expiresInHours,
      sender: keypair.publicKey(),
      ...(handle ? { handle } : {}),
    },
  });
  if (prepared.status !== 200) return { prepared, sent: null };

  const signedXdr = sign(
    read(prepared).xdr,
    read(prepared).networkPassphrase,
    keypair,
  );
  const sent = await api("/api/claims/submit", {
    method: "POST",
    body: { xdr: signedXdr },
  });

  return { prepared, sent, signedXdr, address: keypair.publicKey() };
}

/**
 * The sender taking their own money back, in their own wallet, once their
 * deadline has passed.
 *
 * This is deliberately NOT a Courier endpoint. The sender's claimant is on the
 * ledger and any Stellar wallet can use it; proving that here is proving the
 * recipient is not the only way out of a claim. Courier's own return path (the
 * relayer's claimant, a day later) is the sweep, and is tested by the sweeper.
 */
export async function reclaimWithWallet({ balanceId, horizonUrl, passphrase }) {
  const { Horizon, Operation, TransactionBuilder: TB } = await import(
    "@stellar/stellar-sdk"
  );
  const keypair = wallet();
  const server = new Horizon.Server(horizonUrl);
  const account = await server.loadAccount(keypair.publicKey());

  const tx = new TB(account, { fee: "10000", networkPassphrase: passphrase })
    .addOperation(Operation.claimClaimableBalance({ balanceId }))
    .setTimeout(120)
    .build();
  tx.sign(keypair);

  const res = await server.submitTransaction(tx);
  return { hash: res.hash };
}
