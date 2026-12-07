/**
 * `npm run float` — what the relayer and the sender can actually spend.
 *
 * "Balance" tells you almost nothing here: every outstanding claim and every
 * recipient account the relayer has sponsored raises an account's minimum
 * balance, and what is below the minimum cannot move. This prints both
 * numbers, plus how many more recipients the float supports, so a dry faucet
 * is diagnosable in one command.
 *
 * It reads the same .env the app does, and prints public keys only.
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair } from "@stellar/stellar-sdk";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function envFile() {
  const out = {};
  const path = resolve(ROOT, ".env");
  if (!existsSync(path)) return out;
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
    `         sponsoring ${a.num_sponsoring ?? 0} entries  (each outstanding claim and each recipient account costs 2)`,
  );
  console.log(
    `         ≈ ${Math.floor(spendable / (1 + Number(env("FAUCET_AMOUNT_XLM", 3))))} more faucet recipients`,
  );
}

console.log(`\nHorizon ${HORIZON}\n`);
await show("relayer", env("STELLAR_RELAYER_SECRET"));
await show("sender", env("STELLAR_SENDER_SECRET"));
console.log("");
