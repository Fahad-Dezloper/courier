/**
 * npm run edge
 *
 * The failure modes a payments product has to survive. Each case asserts an
 * outcome, so this is a test, not a tour.
 *
 *  1. Replaying a claim link that was already redeemed.
 *  2. Claiming with the wrong secret key.
 *  3. Second claim to an EXISTING recipient account (relayer retry / repeat
 *     payee): must skip createAccount and still work.
 *  4. Adding a sponsored trustline to an already-existing, zero-XLM account.
 *  5. getClaimStatus on a balance id that never existed.
 */
import { Keypair } from '@stellar/stellar-sdk';
import { createClaim, claimFunds, getClaimStatus } from '../src/index.js';
import { server, env } from '../src/config.js';

let failures = 0;
function check(name, ok, detail = '') {
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
}

async function balancesOf(publicKey) {
  const a = await server().loadAccount(publicKey).catch(() => null);
  if (!a) return null;
  return a.balances.map((b) =>
    b.asset_type === 'native' ? `${b.balance} XLM` : `${b.balance} ${b.asset_code}`
  );
}

async function main() {
  const assetCode = env('TEST_ASSET_CODE');
  const assetIssuer = env('ISSUER_PUBLIC');

  console.log('\n[1] replay a redeemed claim link');
  const c1 = await createClaim({ amount: '1.5', expiresInHours: 24 });
  const r1 = await claimFunds({
    recipientSecret: c1.recipientSecret,
    balanceId: c1.balanceId,
  });
  check('first claim succeeds', !!r1.txHash, r1.txHash);
  let replayErr = null;
  try {
    await claimFunds({ recipientSecret: c1.recipientSecret, balanceId: c1.balanceId });
  } catch (e) {
    replayErr = e;
  }
  check(
    'replay is rejected',
    !!replayErr,
    replayErr ? replayErr.message.slice(0, 110) : 'NO ERROR — double spend!'
  );

  console.log('\n[2] claim with the wrong secret');
  const c2 = await createClaim({ amount: '1.5', expiresInHours: 24 });
  const impostor = Keypair.random();
  let wrongKeyErr = null;
  try {
    await claimFunds({ recipientSecret: impostor.secret(), balanceId: c2.balanceId });
  } catch (e) {
    wrongKeyErr = e;
  }
  const codes = wrongKeyErr?.horizon?.extras?.result_codes;
  check(
    'wrong key cannot claim',
    !!wrongKeyErr,
    codes ? JSON.stringify(codes) : wrongKeyErr?.message.slice(0, 110)
  );
  const stillPending = await getClaimStatus({ balanceId: c2.balanceId });
  check('balance still pending after failed attempt', stillPending.state === 'pending', stillPending.state);

  console.log('\n[3] second XLM claim to an account that ALREADY exists');
  const payee = Keypair.fromSecret(c1.recipientSecret).publicKey();
  const c3 = await createClaim({
    amount: '2.25',
    expiresInHours: 24,
    recipientPublicKey: payee, // address the known key from case 1
  });
  check('known-address claim returns no secret', c3.recipientSecret === null);
  const r3 = await claimFunds({
    recipientSecret: c1.recipientSecret,
    balanceId: c3.balanceId,
  });
  check('repeat payee claim succeeds', !!r3.txHash, r3.txHash);
  check(
    'createAccount was skipped',
    !r3.operations.some((o) => o.includes('createAccount')),
    r3.operations.join(' + ')
  );
  console.log(`        balances now: ${(await balancesOf(r3.recipientPublicKey)).join(' | ')}`);

  if (assetCode && assetIssuer) {
    console.log('\n[4] sponsored trustline on an existing zero-reserve account');
    const c4 = await createClaim({
      amount: '5',
      assetCode,
      assetIssuer,
      expiresInHours: 24,
      recipientPublicKey: payee,
    });
    const r4 = await claimFunds({
      recipientSecret: c1.recipientSecret,
      balanceId: c4.balanceId,
    });
    check('asset claim to existing account succeeds', !!r4.txHash, r4.txHash);
    check(
      'changeTrust present, createAccount absent',
      r4.operations.some((o) => o.includes('changeTrust')) &&
        !r4.operations.some((o) => o.includes('createAccount')),
      r4.operations.join(' + ')
    );
    console.log(`        balances now: ${(await balancesOf(r4.recipientPublicKey)).join(' | ')}`);
  } else {
    console.log('\n[4] skipped (no TEST_ASSET_CODE; run npm run issue-asset)');
  }

  console.log('\n[5] status of a balance id that never existed');
  const bogus = '00000000' + 'ab'.repeat(32);
  const st = await getClaimStatus({ balanceId: bogus });
  check("unknown id reports 'missing'", st.state === 'missing', st.state);

  console.log('');
  if (failures) {
    console.error(`${failures} edge case(s) FAILED`);
    process.exit(1);
  }
  console.log('all edge cases passed');
}

main().catch((e) => {
  console.error('\nedge-cases crashed:', e.message);
  if (e.horizon) console.error(JSON.stringify(e.horizon, null, 2));
  process.exit(1);
});
