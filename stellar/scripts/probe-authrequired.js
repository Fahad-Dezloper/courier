/**
 * npm run probe:auth
 *
 * Turns the biggest mainnet unknown into a measured fact.
 *
 * Most real Stellar issuers (anchors, many regulated stablecoins) set
 * AUTH_REQUIRED, so a newly created trustline starts UNAUTHORIZED. This script
 * issues such an asset on testnet and runs the real claim flow against it, to
 * find out exactly where and how Courier breaks.
 *
 * Then it applies the fix (issuer authorizes the trustline) and re-runs, so we
 * know both the failure mode and the remedy.
 */
import {
  Keypair,
  Operation,
  TransactionBuilder,
  Asset,
  AuthRequiredFlag,
  AuthRevocableFlag,
  BASE_FEE,
} from '@stellar/stellar-sdk';
import { createClaim, claimFunds } from '../src/index.js';
import {
  server,
  senderKeypair,
  relayerKeypair,
  NETWORK_PASSPHRASE,
  FRIENDBOT_URL,
} from '../src/config.js';

const FEE = String(Number(BASE_FEE) * 10);
const CODE = 'AUTHREQ';

function explain(err) {
  const d = err?.response?.data ?? err?.horizon;
  if (!d) return err.message;
  return JSON.stringify(d.extras?.result_codes ?? d);
}

async function friendbot(pub) {
  const r = await fetch(`${FRIENDBOT_URL().replace(/\/$/, '')}?addr=${pub}`);
  const t = await r.text();
  if (!r.ok && !t.includes('op_already_exists')) throw new Error(t.slice(0, 200));
}

async function send(kp, ops) {
  const srv = server();
  const acct = await srv.loadAccount(kp.publicKey());
  const b = new TransactionBuilder(acct, {
    fee: FEE,
    networkPassphrase: NETWORK_PASSPHRASE(),
  });
  for (const o of ops) b.addOperation(o);
  const tx = b.setTimeout(120).build();
  tx.sign(kp);
  return srv.submitTransaction(tx);
}

async function main() {
  const srv = server();
  const sender = senderKeypair();
  const relayer = relayerKeypair();

  // --- an issuer that demands authorization -----------------------------
  const issuer = Keypair.random();
  await friendbot(issuer.publicKey());
  console.log(`issuer ${issuer.publicKey()} (AUTH_REQUIRED + AUTH_REVOCABLE)`);

  await send(issuer, [
    Operation.setOptions({
      setFlags: AuthRequiredFlag | AuthRevocableFlag,
    }),
  ]);
  const asset = new Asset(CODE, issuer.publicKey());

  // --- the sender needs an AUTHORIZED trustline to hold it at all -------
  await send(sender, [Operation.changeTrust({ asset })]);
  console.log('sender trustline created (unauthorized)');

  await send(issuer, [
    Operation.setTrustLineFlags({
      trustor: sender.publicKey(),
      asset,
      flags: { authorized: true },
    }),
  ]);
  console.log('issuer authorized the sender');

  await send(issuer, [
    Operation.payment({ destination: sender.publicKey(), asset, amount: '1000' }),
  ]);
  console.log('sender funded with 1000 ' + CODE);

  // --- now the actual question ------------------------------------------
  console.log('\n[A] createClaim for an AUTH_REQUIRED asset');
  let claim;
  try {
    claim = await createClaim({
      amount: '10',
      assetCode: CODE,
      assetIssuer: issuer.publicKey(),
      expiresInHours: 24,
    });
    console.log(`    SUCCEEDED. tx ${claim.txHash}`);
    console.log(`    balanceId ${claim.balanceId}`);
  } catch (e) {
    console.log(`    FAILED: ${explain(e)}`);
    console.log('    => an AUTH_REQUIRED asset cannot even be put in a claim.');
    return;
  }

  console.log('\n[B] claimFunds with a brand-new key (no authorization anywhere)');
  try {
    const r = await claimFunds({
      recipientSecret: claim.recipientSecret,
      balanceId: claim.balanceId,
    });
    console.log(`    SUCCEEDED UNEXPECTEDLY. tx ${r.txHash}`);
    console.log('    => AUTH_REQUIRED does NOT block the claim path.');
  } catch (e) {
    console.log(`    FAILED (this is the mainnet trap): ${explain(e)}`);
    console.log('    => the recipient gets an unauthorized trustline and the');
    console.log('       claim operation is rejected. The whole tx reverts, so');
    console.log('       the recipient account is NOT created either.');

    const exists = await srv.loadAccount(claim.recipientPublicKey).catch(() => null);
    console.log(`    recipient account on ledger: ${exists ? 'EXISTS' : 'does not exist (full revert)'}`);

    // --- the remedy: pre-create + authorize, then claim ----------------
    console.log('\n[C] remedy: relayer creates + sponsors the trustline, issuer');
    console.log('    authorizes it, then the claim is retried');
    const recipient = Keypair.fromSecret(claim.recipientSecret);

    const relayerAcct = await srv.loadAccount(relayer.publicKey());
    const prep = new TransactionBuilder(relayerAcct, {
      fee: FEE,
      networkPassphrase: NETWORK_PASSPHRASE(),
    })
      .addOperation(
        Operation.beginSponsoringFutureReserves({
          sponsoredId: recipient.publicKey(),
          source: relayer.publicKey(),
        })
      )
      .addOperation(
        Operation.createAccount({
          destination: recipient.publicKey(),
          startingBalance: '0',
          source: relayer.publicKey(),
        })
      )
      .addOperation(Operation.changeTrust({ asset, source: recipient.publicKey() }))
      .addOperation(
        Operation.endSponsoringFutureReserves({ source: recipient.publicKey() })
      )
      .setTimeout(120)
      .build();
    prep.sign(relayer, recipient);
    const prepRes = await srv.submitTransaction(prep).catch((e) => {
      throw new Error(`prep failed: ${explain(e)}`);
    });
    console.log(`    account + unauthorized trustline created, tx ${prepRes.hash}`);

    const authRes = await send(issuer, [
      Operation.setTrustLineFlags({
        trustor: recipient.publicKey(),
        asset,
        flags: { authorized: true },
      }),
    ]);
    console.log(`    issuer authorized the recipient, tx ${authRes.hash}`);

    const r2 = await claimFunds({
      recipientSecret: claim.recipientSecret,
      balanceId: claim.balanceId,
    });
    console.log(`    claim now SUCCEEDS, tx ${r2.txHash}`);
    console.log(`    operations: ${r2.operations.join(' + ')}`);
    const after = await srv.loadAccount(recipient.publicKey());
    const bal = after.balances.find((b) => b.asset_code === CODE);
    console.log(`    recipient holds ${bal.balance} ${CODE} (authorized: ${bal.is_authorized})`);
    console.log(`    recipient ${recipient.publicKey()}`);
  }
}

main().catch((e) => {
  console.error('\nprobe:auth failed:', e.message, explain(e));
  process.exit(1);
});
