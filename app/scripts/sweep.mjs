#!/usr/bin/env node
/**
 * Trigger the sweep by hand, the way the cron does.
 *
 *   npm run sweep                         against http://localhost:3300
 *   npm run sweep -- https://courier.cash  against a deployment
 *
 * Reads CRON_SECRET out of .env so the secret never has to be typed on a
 * command line, where it would land in shell history. Prints what came back.
 *
 * The cron in vercel.json does this hourly. This exists for the first run
 * after a deploy, when you want to see the answer rather than trust it.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

function env(name) {
  try {
    const text = readFileSync(resolve(process.cwd(), ".env"), "utf8");
    for (const line of text.split("\n")) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
      if (m && m[1] === name) return m[2].trim().replace(/^["']|["']$/g, "");
    }
  } catch {
    /* no .env: fall through to the process environment */
  }
  return process.env[name] ?? "";
}

const base = (process.argv[2] ?? "http://localhost:3300").replace(/\/$/, "");
const secret = env("CRON_SECRET");

if (!secret) {
  console.error(
    "No CRON_SECRET in .env or the environment.\n" +
      "The route refuses every call without it, which is the point.\n" +
      "  openssl rand -hex 32",
  );
  process.exit(1);
}

const url = `${base}/api/cron/sweep`;
console.log(`sweeping  ${url}`);

const r = await fetch(url, {
  headers: { authorization: `Bearer ${secret}` },
  signal: AbortSignal.timeout(300_000),
});

const text = await r.text();
let body;
try {
  body = JSON.parse(text);
} catch {
  body = text;
}

if (r.status === 404) {
  console.error(
    "\n404. Either the route is not deployed, or the secret does not match " +
      "the one the server has. It answers 404 rather than 401 on purpose, so " +
      "a stranger cannot even confirm the route exists.",
  );
  process.exit(1);
}

if (!r.ok) {
  console.error(`\n${r.status}`, body);
  process.exit(1);
}

const swept = body?.swept ?? 0;
const failed = body?.failed ?? 0;
console.log(`\nreclaimed ${swept}, failed ${failed}`);
for (const b of body?.balances ?? []) {
  console.log(`  ${b.amount.padStart(14)} XLM   ${b.balanceId}   tx ${b.txHash}`);
}
if (swept === 0 && failed === 0) {
  console.log("  nothing was due, which is the usual answer");
}
