/**
 * npm run demo          -> native XLM happy path
 * npm run demo:asset    -> custom asset happy path (exercises sponsored trustline)
 *
 * Proves: a key that has never existed on the ledger ends up holding money,
 * having paid nothing and having needed no XLM at any point.
 */
import { Keypair } from '@stellar/stellar-sdk';
import { createClaim, claimFunds, getClaimStatus } from '../src/index.js';
import { server, env, HORIZON_URL, NETWORK_PASSPHRASE } from '../src/config.js';

const useAsset = process.argv.includes('--asset');

const EXPERT = 'https://stellar.expert/explorer/testnet';
const line = (n = 74) => console.log('-'.repeat(n));

async function accountState(publicKey) {
  const srv = server();
  const acct = await srv.loadAccount(publicKey).catch(() => null);
  if (!acct) return { exists: false };
  return {
    exists: true,
    sequence: acct.sequence,
    balances: acct.balances.map((b) =>
      b.asset_type === 'native'
        ? `${b.balance} XLM`
        : `${b.balance} ${b.asset_code} (sponsor: ${b.sponsor ?? 'none'})`
    ),
    sponsor: acct.sponsor ?? null,
    numSponsored: acct.num_sponsored ?? 0,
  };
}

async function main() {
  console.log('COURIER — send money to someone with no wallet, no account, no XLM');
  console.log(`network : ${NETWORK_PASSPHRASE()}`);
  console.log(`horizon : ${HORIZON_URL()}`);
  line();

  let assetCode, assetIssuer, amount;
  if (useAsset) {
    assetCode = env('TEST_ASSET_CODE');
    assetIssuer = env('ISSUER_PUBLIC');
    if (!assetCode || !assetIssuer) {
      throw new Error('No test asset in .env. Run: npm run issue-asset');
    }
    amount = '25.5';
    console.log(`asset   : ${assetCode}:${assetIssuer}`);
  } else {
    amount = '12.5';
    console.log('asset   : XLM (native)');
  }
  console.log(`amount  : ${amount}`);
  console.log(`sender  : ${env('SENDER_PUBLIC')}`);
  console.log(`relayer : ${env('RELAYER_PUBLIC')}`);
  line();

  // ---- STEP 1: sender creates the claim --------------------------------
  console.log('\n[1] createClaim — sender locks funds, two claimants');
  const claim = await createClaim({
    amount,
    assetCode,
    assetIssuer,
    expiresInHours: 72,
  });
  console.log(`    tx hash        : ${claim.txHash}`);
  console.log(`    ${EXPERT}/tx/${claim.txHash}`);
  console.log(`    balanceId      : ${claim.balanceId}`);
  console.log(`    recipient pub  : ${claim.recipientPublicKey}`);
  console.log(`    expires at     : ${claim.expiresAt}`);
  console.log(`    fee charged    : ${claim.feeChargedStroops} stroops`);
  console.log(`    claim url      : ${claim.claimUrl.replace(/&k=S[A-Z0-9]+/, '&k=<secret>')}`);

  // ---- PROVE the recipient truly does not exist ------------------------
  const before = await accountState(claim.recipientPublicKey);
  console.log(`\n    recipient account on ledger BEFORE claim: ${before.exists ? 'EXISTS' : 'DOES NOT EXIST (404)'}`);
  if (before.exists) throw new Error('recipient should not exist yet');

  // ---- STEP 2: status is pending ---------------------------------------
  console.log('\n[2] getClaimStatus');
  const s1 = await getClaimStatus({ balanceId: claim.balanceId });
  console.log(`    state   : ${s1.state}`);
  console.log(`    amount  : ${s1.amount} ${s1.asset}`);
  for (const c of s1.claimants) {
    console.log(`    claimant: ${c.destination}`);
    console.log(`              predicate ${JSON.stringify(c.predicate)}`);
  }

  // ---- STEP 3: claim with the brand-new key ----------------------------
  console.log('\n[3] claimFunds — relayer sources + pays, recipient only signs');
  const relayerBefore = (await accountState(env('RELAYER_PUBLIC'))).balances[0];
  const claimed = await claimFunds({
    recipientSecret: claim.recipientSecret,
    balanceId: claim.balanceId,
  });
  console.log(`    tx hash        : ${claimed.txHash}`);
  console.log(`    ${EXPERT}/tx/${claimed.txHash}`);
  console.log('    operations     :');
  claimed.operations.forEach((o, i) => console.log(`      ${i + 1}. ${o}`));
  console.log(`    fee charged    : ${claimed.feeChargedStroops} stroops`);
  console.log(`    relayer paid   : ${claimed.relayerSpentXlm} XLM (fee + held reserves)`);
  console.log(`    relayer before : ${relayerBefore}`);

  // ---- PROVE the recipient now exists and holds the money -------------
  const after = await accountState(claim.recipientPublicKey);
  console.log(`\n    recipient account AFTER claim: ${after.exists ? 'EXISTS' : 'MISSING'}`);
  console.log(`    recipient id   : ${claim.recipientPublicKey}`);
  console.log(`    ${EXPERT}/account/${claim.recipientPublicKey}`);
  console.log(`    balances       : ${after.balances.join(' | ')}`);
  console.log(`    sponsored by   : ${after.sponsor ?? '(account reserve sponsor: see num_sponsoring on relayer)'}`);
  if (!after.exists) throw new Error('recipient account was not created');

  // ---- STEP 4: status is claimed --------------------------------------
  console.log('\n[4] getClaimStatus again');
  const s2 = await getClaimStatus({ balanceId: claim.balanceId });
  console.log(`    state     : ${s2.state}`);
  console.log(`    claimed by: ${s2.claimedBy}`);
  console.log(`    claim tx  : ${s2.claimTxHash}`);

  // ---- The recipient's key really controls the funds ------------------
  const kp = Keypair.fromSecret(claim.recipientSecret);
  console.log(`\n    secret in the link derives ${kp.publicKey()}`);
  console.log(`    matches funded account     ${kp.publicKey() === claim.recipientPublicKey}`);

  line();
  console.log('\nPROOF SUMMARY');
  console.log(`  create tx         ${claim.txHash}`);
  console.log(`  claim  tx         ${claimed.txHash}`);
  console.log(`  balance id        ${claim.balanceId}`);
  console.log(`  new account       ${claim.recipientPublicKey}`);
  console.log(`  relayer cost      ${claimed.relayerSpentXlm} XLM`);
  console.log(`  final state       ${s2.state}`);
}

main().catch((e) => {
  console.error('\nDEMO FAILED:', e.message);
  if (e.horizon) console.error(JSON.stringify(e.horizon, null, 2));
  process.exit(1);
});
