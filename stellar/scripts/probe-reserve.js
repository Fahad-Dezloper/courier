/**
 * npm run probe:reserve
 *
 * Measures what an OUTSTANDING claim actually costs the sender. The balance
 * delta alone is misleading, so this reads Horizon's own account fields and
 * applies the protocol minimum-balance formula before and after.
 *
 * Uses a 25s deadline and reclaims at the end, so it leaves no litter.
 */
import { createClaim, reclaim } from '../src/index.js';
import { server, env, HORIZON_URL } from '../src/config.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function ledgerParams() {
  const r = await fetch(`${HORIZON_URL().replace(/\/$/, '')}/ledgers?order=desc&limit=1`);
  const l = (await r.json())._embedded.records[0];
  return { reserve: Number(l.base_reserve_in_stroops) / 1e7 };
}

async function snapshot(label, publicKey, reserve) {
  const a = await server().loadAccount(publicKey);
  const balance = Number(a.balances.find((b) => b.asset_type === 'native').balance);
  const sub = a.subentry_count;
  const sponsoring = Number(a.num_sponsoring ?? 0);
  const sponsored = Number(a.num_sponsored ?? 0);
  const min = (2 + sub + sponsoring - sponsored) * reserve;
  console.log(
    `  ${label.padEnd(18)} balance=${balance.toFixed(7)} subentries=${sub} ` +
      `sponsoring=${sponsoring} min=${min.toFixed(7)} spendable=${(balance - min).toFixed(7)}`
  );
  return { balance, sub, sponsoring, min, spendable: balance - min };
}

async function main() {
  const { reserve } = await ledgerParams();
  const sender = env('SENDER_PUBLIC');
  console.log(`base_reserve = ${reserve} XLM`);
  console.log(`sender ${sender}\n`);

  const before = await snapshot('before create', sender, reserve);

  // --asset proves the entry reserve is denominated in XLM even when the
  // claim itself carries a non-native asset.
  const useAsset = process.argv.includes('--asset');
  const amount = useAsset ? '10' : '3';
  const claim = await createClaim({
    amount,
    assetCode: useAsset ? env('TEST_ASSET_CODE') : undefined,
    assetIssuer: useAsset ? env('ISSUER_PUBLIC') : undefined,
    expiresInHours: 25 / 3600,
  });
  if (useAsset) console.log(`\n  (claim asset: ${claim.asset})`);
  console.log(`\n  created claim ${claim.balanceId}`);
  console.log(`  tx ${claim.txHash}, amount ${amount} XLM, fee ${claim.feeChargedStroops} stroops\n`);

  const during = await snapshot('claim outstanding', sender, reserve);

  const feeXlm = Number(claim.feeChargedStroops) / 1e7;
  // Only a native claim moves XLM out of `balance`; an asset claim does not.
  const xlmSent = useAsset ? 0 : Number(amount);
  const balanceDrop = before.balance - during.balance;
  const spendableDrop = before.spendable - during.spendable;

  console.log('');
  console.log(`  balance dropped   ${balanceDrop.toFixed(7)} XLM`);
  console.log(`  XLM sent + fee    ${(xlmSent + feeXlm).toFixed(7)} XLM`);
  console.log(
    `  => reserve taken from balance: ${(balanceDrop - xlmSent - feeXlm).toFixed(7)} XLM`
  );
  console.log(`  spendable dropped ${spendableDrop.toFixed(7)} XLM`);
  console.log(
    `  => XLM LOCKED per outstanding claim: ${(spendableDrop - xlmSent - feeXlm).toFixed(7)} XLM`
  );

  console.log('\n  waiting out the deadline, then reclaiming to clean up...');
  await sleep(Math.max(0, new Date(claim.expiresAt).getTime() - Date.now() + 12_000));
  const r = await reclaim({ balanceId: claim.balanceId });
  console.log(`  reclaimed, tx ${r.hash ?? r.txHash}`);

  await snapshot('after reclaim', sender, reserve);
}

main().catch((e) => {
  console.error('probe failed:', e.message);
  if (e.horizon) console.error(JSON.stringify(e.horizon, null, 2));
  process.exit(1);
});
