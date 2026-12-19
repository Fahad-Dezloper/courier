/**
 * `npm run float` — what the relayer and its channels can actually spend.
 *
 * "Balance" tells you almost nothing here: every outstanding claim whose
 * reserve the relayer sponsors, and every recipient account it has opened,
 * raises its minimum balance, and what is below the minimum cannot move. This
 * prints both numbers, so an account that has quietly run out of room is
 * diagnosable in one command.
 *
 * Senders' own wallets are not shown and are none of this script's business:
 * Courier holds no key to them.
 *
 * It reads the same .env the app does, and prints public keys only. Pass
 * another file to check a different set before deploying it:
 *
 *   npm run float -- .env.mainnet
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair } from "@stellar/stellar-sdk";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Which env file to read. `.env` by default, or any other one by argument:
 *
 *   npm run float -- .env.mainnet
 *
 * That form is how a mainnet set is checked before it is deployed anywhere —
 * `setup:mainnet` writes `.env.mainnet` deliberately, so that a mistake cannot
 * repoint a working local setup at real money, and this reads it in place
 * rather than asking anybody to rename it.
 */
function envFile() {
  const out = {};
  const named = process.argv.slice(2).find((a) => !a.startsWith("-"));
  const path = resolve(ROOT, named ?? ".env");
  if (!existsSync(path)) {
    if (named) {
      console.error(`No such file: ${path}`);
      process.exit(1);
    }
    return out;
  }
  for (const raw of readFileSync(path, "utf8").split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[line.slice(0, eq).trim()] = value;
  }
  return out;
}

const file = envFile();
const env = (key, fallback) => process.env[key] ?? file[key] ?? fallback;

const HORIZON = env("STELLAR_HORIZON_URL", "https://horizon-testnet.stellar.org");
const BASE_RESERVE = 0.5;

async function show(label, secret) {
  if (!secret || secret.startsWith("S...")) {
    console.log(`${label.padEnd(8)} not configured`);
    return;
  }
  const publicKey = Keypair.fromSecret(secret).publicKey();
  const res = await fetch(`${HORIZON}/accounts/${publicKey}`);
  if (!res.ok) {
    console.log(`${label.padEnd(8)} ${publicKey}  NOT FUNDED (${res.status})`);
    return;
  }
  const a = await res.json();
  const balance = Number(a.balances.find((b) => b.asset_type === "native")?.balance ?? 0);
  const entries =
    2 + Number(a.subentry_count ?? 0) + Number(a.num_sponsoring ?? 0) - Number(a.num_sponsored ?? 0);
  const minimum = Math.max(1, entries) * BASE_RESERVE;
  const spendable = Math.max(0, balance - minimum);

  console.log(`${label.padEnd(8)} ${publicKey}`);
  console.log(
    `         balance ${balance.toFixed(4)}  reserved ${minimum.toFixed(2)}  spendable ${spendable.toFixed(4)} XLM`,
  );
  console.log(
    `         sponsoring ${a.num_sponsoring ?? 0} entries  (3 per outstanding claim, 2 per recipient account)`,
  );
  // What the relayer spends per claim is reserve, not amount: 1.5 XLM locked
  // while it is outstanding and ~1.05 for the recipient's account if it is
  // collected. The amount comes out of the sender's own wallet and costs the
  // relayer nothing, which is why the cap does not appear here any more.
  console.log(
    `         ≈ ${Math.floor(Math.max(0, spendable - 25) / 2.55)} more claims it can carry at once`,
  );
}

/**
 * Channels hold fee money and nothing else, so the interesting number is not
 * "spendable" but "will this one still pay a fee tomorrow". A dry channel is
 * not a lost float, it is a lane that has closed: the engine drops to the
 * channels that are left and gets slower, which is a failure worth seeing
 * before a demo rather than during one.
 */
async function showChannels(secrets) {
  const list = (secrets ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  if (list.length === 0) {
    console.log(
      "channels none configured  (relayer transactions queue one per ledger\n" +
        "         — run `npm run setup:channels` to open more lanes)",
    );
    return;
  }

  console.log(`channels ${list.length} configured`);
  let dry = 0;
  for (const [i, secret] of list.entries()) {
    const publicKey = Keypair.fromSecret(secret).publicKey();
    const res = await fetch(`${HORIZON}/accounts/${publicKey}`);
    if (!res.ok) {
      dry += 1;
      console.log(`         ${String(i).padStart(2)}  ${publicKey}  NOT FUNDED (${res.status})`);
      continue;
    }
    const a = await res.json();
    const balance = Number(a.balances.find((b) => b.asset_type === "native")?.balance ?? 0);
    // A channel is never a sponsor and holds no subentries, so its floor is
    // just the account reserve.
    const spendable = Math.max(0, balance - 1);
    const fees = Math.floor(spendable / 0.0001); // 1000 stroops, the configured cap
    if (spendable <= 0) dry += 1;
    console.log(
      `         ${String(i).padStart(2)}  ${publicKey}  ${balance.toFixed(4)} XLM  ≈ ${fees.toLocaleString()} more fees`,
    );
  }
  if (dry > 0) {
    console.log(`\n         ${dry} of ${list.length} channels cannot pay a fee.`);
  }
}

console.log(`\nHorizon ${HORIZON}\n`);
await show("relayer", env("STELLAR_RELAYER_SECRET"));
await showChannels(env("STELLAR_CHANNEL_SECRETS"));
console.log("");
