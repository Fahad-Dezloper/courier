/**
 * npm run demo:reclaim
 *
 * Proves the reclaim path, which is the part of the design that stops
 * unclaimed money from being destroyed forever.
 *
 * It creates a claim with a ~20 second deadline, then:
 *   a) attempts reclaim BEFORE the deadline and shows the ledger refusing it
 *      (op_claim_claimable_balance -> CLAIM_CLAIMABLE_BALANCE_CANNOT_CLAIM)
 *   b) waits past the deadline and reclaims successfully
 *   c) shows getClaimStatus reporting 'reclaimed'
 */
import { createClaim, reclaim, getClaimStatus } from '../src/index.js';
import { server, env, NETWORK_PASSPHRASE } from '../src/config.js';

const EXPERT = 'https://stellar.expert/explorer/testnet';
const DEADLINE_SECONDS = 20;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const line = (n = 74) => console.log('-'.repeat(n));

async function nativeBalance(publicKey) {
  const acct = await server().loadAccount(publicKey);
  return acct.balances.find((b) => b.asset_type === 'native').balance;
}

async function main() {
  console.log('COURIER — reclaim path');
  console.log(`network : ${NETWORK_PASSPHRASE()}`);
  line();

  const senderPub = env('SENDER_PUBLIC');
  const amount = '7.75';

  const before = await nativeBalance(senderPub);
  console.log(`sender balance before : ${before} XLM`);

  console.log(`\n[1] createClaim amount=${amount} XLM, deadline in ${DEADLINE_SECONDS}s`);
  const claim = await createClaim({
    amount,
    expiresInHours: DEADLINE_SECONDS / 3600,
  });
  console.log(`    tx hash   : ${claim.txHash}`);
  console.log(`    ${EXPERT}/tx/${claim.txHash}`);
  console.log(`    balanceId : ${claim.balanceId}`);
  console.log(`    expiresAt : ${claim.expiresAt}`);
  console.log(`    (recipient secret is generated but deliberately never used)`);

  const afterLock = await nativeBalance(senderPub);
  console.log(`\n    sender balance after lock : ${afterLock} XLM`);

  console.log('\n[2] reclaim BEFORE deadline — must be rejected');
  try {
    const bad = await reclaim({ balanceId: claim.balanceId });
    console.log(`    UNEXPECTED SUCCESS: ${bad.txHash}`);
    console.log('    (the predicate did not hold the money. Investigate.)');
  } catch (e) {
    const codes = e.horizon?.extras?.result_codes;
    console.log(`    rejected as expected: ${codes ? JSON.stringify(codes) : e.message}`);
  }

  const waitMs = Math.max(
    0,
    new Date(claim.expiresAt).getTime() - Date.now() + 12_000
  );
  console.log(`\n[3] waiting ${Math.round(waitMs / 1000)}s for the deadline + a few ledger closes`);
  await sleep(waitMs);

  console.log('\n[4] reclaim AFTER deadline');
  const ok = await reclaim({ balanceId: claim.balanceId });
  console.log(`    tx hash : ${ok.txHash}`);
  console.log(`    ${EXPERT}/tx/${ok.txHash}`);
  console.log(`    fee     : ${ok.feeChargedStroops} stroops`);

  const afterReclaim = await nativeBalance(senderPub);
  console.log(`\n    sender balance after reclaim : ${afterReclaim} XLM`);
  console.log(
    `    recovered ${(Number(afterReclaim) - Number(afterLock)).toFixed(7)} XLM of the ${amount} locked`
  );

  console.log('\n[5] getClaimStatus');
  const st = await getClaimStatus({ balanceId: claim.balanceId });
  console.log(`    state     : ${st.state}`);
  console.log(`    claimed by: ${st.claimedBy}`);
  console.log(`    claim tx  : ${st.claimTxHash}`);

  line();
  console.log('\nPROOF SUMMARY');
  console.log(`  create tx   ${claim.txHash}`);
  console.log(`  reclaim tx  ${ok.txHash}`);
  console.log(`  balance id  ${claim.balanceId}`);
  console.log(`  final state ${st.state}`);
}

main().catch((e) => {
  console.error('\nRECLAIM DEMO FAILED:', e.message);
  if (e.horizon) console.error(JSON.stringify(e.horizon, null, 2));
  process.exit(1);
});
