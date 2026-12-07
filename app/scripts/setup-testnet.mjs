/**
 * One-time local setup: create and friendbot-fund a relayer and a sender on
 * Stellar testnet, then write them into `app/.env`.
 *
 * Run it with `npm run setup:testnet`. It never overwrites an existing .env —
 * delete the file yourself if you mean to rotate the keys, so a stray run
 * cannot orphan a float that still has claims outstanding against it.
 *
 * Secrets are printed nowhere. Public keys are, because they are public and
 * you will want them to check the float on stellar.expert.
 *
 * Friendbot is testnet-only. On mainnet both accounts have to be funded and
 * key-managed for real, and the relayer in particular is a hot wallet whose
 * key signs every redemption.
 */

import { existsSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair } from "@stellar/stellar-sdk";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ENV_PATH = resolve(ROOT, ".env");

const FRIENDBOT = "https://friendbot.stellar.org";
const HORIZON = "https://horizon-testnet.stellar.org";

async function fund(keypair, label) {
  const res = await fetch(`${FRIENDBOT}?addr=${keypair.publicKey()}`);
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`friendbot refused the ${label}: ${res.status} ${body.slice(0, 300)}`);
  }
  const account = await fetch(`${HORIZON}/accounts/${keypair.publicKey()}`).then((r) =>
    r.json(),
  );
  const balance = account?.balances?.find((b) => b.asset_type === "native")?.balance;
  console.log(`  ${label.padEnd(8)} ${keypair.publicKey()}  ${balance} XLM`);
  return balance;
}

async function main() {
  if (existsSync(ENV_PATH)) {
    console.error(
      `${ENV_PATH} already exists. Delete it first if you really mean to mint new keys.`,
    );
    process.exit(1);
  }

  console.log("Creating testnet accounts…");
  const relayer = Keypair.random();
  const sender = Keypair.random();

  await fund(relayer, "relayer");
  await fund(sender, "sender");

  const lines = [
    "# Written by `npm run setup:testnet`. TESTNET KEYS ONLY.",
    "# Never commit this file; .gitignore already covers .env*.",
    "",
    `STELLAR_HORIZON_URL=${HORIZON}`,
    'STELLAR_NETWORK_PASSPHRASE="Test SDF Network ; September 2015"',
    "STELLAR_FEE_PER_OP=1000",
    "",
    "# Signs every redemption and sponsors every recipient reserve.",
    `STELLAR_RELAYER_SECRET=${relayer.secret()}`,
    "",
    "# Holds the float that is sent, and is the reclaim destination.",
    `STELLAR_SENDER_SECRET=${sender.secret()}`,
    "",
    "COURIER_MAX_SEND_XLM=100",
    "COURIER_MIN_FLOAT_XLM=25",
    "COURIER_SEND_PER_IP_PER_HOUR=10",
    "",
    "FAUCET_AMOUNT_XLM=3",
    "FAUCET_EXPIRES_HOURS=24",
    "FAUCET_PER_IP_PER_DAY=10",
    "FAUCET_GLOBAL_PER_DAY=200",
    "",
  ];

  writeFileSync(ENV_PATH, lines.join("\n"), { mode: 0o600 });
  console.log(`\nWrote ${ENV_PATH} (mode 600).`);
  console.log("Restart `npm run dev` if it was already running.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
