/**
 * Courier transaction engine.
 *
 * Problem: pay someone who has no wallet, no Stellar account and no XLM.
 *
 * Mechanic: the sender locks funds into a ClaimableBalance with two claimants
 * (recipient = UNCONDITIONAL, sender = NOT(BEFORE_ABSOLUTE_TIME(deadline))).
 * The claim link carries a brand-new secret key whose account does not exist.
 * To redeem, a relayer submits ONE transaction that it sources and pays for,
 * wrapping the recipient's account creation + trustline in a sponsorship
 * sandwich, so the recipient never needs XLM of their own.
 *
 * Public API (stable, the UI imports these):
 *   createClaim({ amount, assetCode?, assetIssuer?, expiresInHours })
 *   claimFunds({ recipientSecret, balanceId })
 *   reclaim({ balanceId })
 *   getClaimStatus({ balanceId })
 */

import {
  Keypair,
  Operation,
  TransactionBuilder,
  Claimant,
  BASE_FEE,
  xdr,
  getClaimableBalanceIdFromResult,
} from '@stellar/stellar-sdk';

import {
  server,
  relayerKeypair,
  senderKeypair,
  resolveAsset,
  NETWORK_PASSPHRASE,
  HORIZON_URL,
  CLAIM_BASE_URL,
  env,
} from './config.js';

/** Fee per operation, in stroops. Horizon charges the network minimum when
 *  there is no surge; this is the ceiling we authorise. */
const FEE_PER_OP = () => env('FEE_PER_OP', String(Number(BASE_FEE) * 10));
const TX_TIMEOUT_SECONDS = 180;

function fmtAmount(amount) {
  const s = String(amount);
  if (!/^\d+(\.\d{1,7})?$/.test(s)) {
    throw new Error(
      `amount must be a positive decimal with <= 7 dp, got ${JSON.stringify(amount)}`
    );
  }
  return s;
}

/** Horizon's own error payload is far more useful than the thrown message. */
function explain(err) {
  const d = err?.response?.data;
  if (!d) return err;
  const codes = d.extras?.result_codes;
  const detail = [
    d.title,
    codes ? `result_codes=${JSON.stringify(codes)}` : null,
    d.extras?.result_xdr ? `result_xdr=${d.extras.result_xdr}` : null,
  ]
    .filter(Boolean)
    .join(' ');
  const wrapped = new Error(`Horizon rejected tx: ${detail || JSON.stringify(d)}`);
  wrapped.horizon = d;
  wrapped.cause = err;
  return wrapped;
}

async function submit(tx) {
  const srv = server();
  try {
    return await srv.submitTransaction(tx);
  } catch (err) {
    throw explain(err);
  }
}

// ---------------------------------------------------------------------------
// 1. createClaim
// ---------------------------------------------------------------------------

/**
 * Lock `amount` of an asset into a claimable balance redeemable by a freshly
 * generated key, with a mandatory reclaim path back to the sender after
 * `expiresInHours`.
 *
 * Pass `recipientPublicKey` to address a key you already know (a repeat payee,
 * or someone who gave you their Stellar address). In that case no secret is
 * generated, `recipientSecret` and `claimUrl` come back null, and the payee
 * claims with their own key. Everything else about the flow is identical.
 *
 * @returns {Promise<{balanceId:string, recipientSecret:string|null, recipientPublicKey:string,
 *   claimUrl:string|null, txHash:string, expiresAt:string, feeChargedStroops:string, asset:string}>}
 */
export async function createClaim({
  amount,
  assetCode,
  assetIssuer,
  expiresInHours = 72,
  recipientPublicKey = null,
}) {
  const value = fmtAmount(amount);
  const asset = resolveAsset(assetCode, assetIssuer);
  const sender = senderKeypair();
  const srv = server();

  // The claim-link identity. Not funded, does not exist on the ledger.
  // When the caller supplies a public key we address that instead, and hold
  // no secret for it.
  const recipient = recipientPublicKey
    ? Keypair.fromPublicKey(recipientPublicKey)
    : Keypair.random();
  const haveSecret = !recipientPublicKey;

  const deadline = Math.floor(Date.now() / 1000) + Math.round(expiresInHours * 3600);

  const claimants = [
    // Anyone holding the link can claim, any time.
    new Claimant(recipient.publicKey(), Claimant.predicateUnconditional()),
    // Sender can only claim once the deadline has passed.
    // NOT(BEFORE_ABSOLUTE_TIME(t)) is true when ledger closeTime >= t.
    new Claimant(
      sender.publicKey(),
      Claimant.predicateNot(Claimant.predicateBeforeAbsoluteTime(String(deadline)))
    ),
  ];

  const senderAccount = await srv.loadAccount(sender.publicKey());
  const tx = new TransactionBuilder(senderAccount, {
    fee: FEE_PER_OP(),
    networkPassphrase: NETWORK_PASSPHRASE(),
  })
    .addOperation(
      Operation.createClaimableBalance({ asset, amount: value, claimants })
    )
    .setTimeout(TX_TIMEOUT_SECONDS)
    .build();

  tx.sign(sender);
  const res = await submit(tx);

  const result = xdr.TransactionResult.fromXDR(res.result_xdr, 'base64');
  const balanceId = getClaimableBalanceIdFromResult(result, 0);

  return {
    balanceId,
    recipientSecret: haveSecret ? recipient.secret() : null,
    recipientPublicKey: recipient.publicKey(),
    claimUrl: haveSecret
      ? `${CLAIM_BASE_URL()}#id=${balanceId}&k=${recipient.secret()}`
      : null,
    txHash: res.hash,
    expiresAt: new Date(deadline * 1000).toISOString(),
    feeChargedStroops: String(res.fee_charged ?? ''),
    asset: asset.isNative() ? 'native' : `${asset.getCode()}:${asset.getIssuer()}`,
  };
}

// ---------------------------------------------------------------------------
// 2. claimFunds  — the hard part
// ---------------------------------------------------------------------------

/**
 * Redeem a claim for a recipient who owns nothing. The relayer sources and
 * pays for the whole transaction; the recipient key only signs.
 *
 * @returns {Promise<{recipientPublicKey:string, amount:string, asset:string, txHash:string,
 *   operations:string[], feeChargedStroops:string, relayerSpentXlm:string}>}
 */
export async function claimFunds({ recipientSecret, balanceId }) {
  if (!recipientSecret) throw new Error('recipientSecret is required');
  if (!balanceId) throw new Error('balanceId is required');

  const recipient = Keypair.fromSecret(recipientSecret);
  const relayer = relayerKeypair();
  const srv = server();

  const balance = await srv
    .claimableBalances()
    .claimableBalance(balanceId)
    .call()
    .catch((err) => {
      throw new Error(
        `claimable balance ${balanceId} not found on ${HORIZON_URL()} ` +
          `(already claimed, reclaimed, or wrong network): ${err.message}`
      );
    });

  const asset = parseHorizonAsset(balance.asset);
  const isNative = asset.isNative();

  // Does the recipient account already exist? If the relayer retried, it may.
  const existing = await srv
    .loadAccount(recipient.publicKey())
    .catch(() => null);

  const relayerBefore = await nativeBalanceOf(srv, relayer.publicKey());
  const relayerAccount = await srv.loadAccount(relayer.publicKey());

  const builder = new TransactionBuilder(relayerAccount, {
    fee: FEE_PER_OP(),
    networkPassphrase: NETWORK_PASSPHRASE(),
  });

  const opNames = [];
  const needsTrustline =
    !isNative &&
    !(existing?.balances ?? []).some(
      (b) =>
        b.asset_code === asset.getCode() && b.asset_issuer === asset.getIssuer()
    );

  // The sponsorship sandwich only opens if there is a reserve to sponsor:
  // either a new account, or a new trustline on an existing one.
  const needsSponsorship = !existing || needsTrustline;

  if (needsSponsorship) {
    builder.addOperation(
      Operation.beginSponsoringFutureReserves({
        sponsoredId: recipient.publicKey(),
        source: relayer.publicKey(),
      })
    );
    opNames.push('beginSponsoringFutureReserves (src: relayer)');
  }

  if (!existing) {
    // startingBalance "0" is legal ONLY inside a sponsorship sandwich.
    builder.addOperation(
      Operation.createAccount({
        destination: recipient.publicKey(),
        startingBalance: '0',
        source: relayer.publicKey(),
      })
    );
    opNames.push('createAccount startingBalance=0 (src: relayer)');
  }

  if (needsTrustline) {
    builder.addOperation(
      Operation.changeTrust({ asset, source: recipient.publicKey() })
    );
    opNames.push(`changeTrust ${asset.getCode()} (src: recipient)`);
  }

  if (needsSponsorship) {
    builder.addOperation(
      Operation.endSponsoringFutureReserves({ source: recipient.publicKey() })
    );
    opNames.push('endSponsoringFutureReserves (src: recipient)');
  }

  builder.addOperation(
    Operation.claimClaimableBalance({
      balanceId,
      source: recipient.publicKey(),
    })
  );
  opNames.push('claimClaimableBalance (src: recipient)');

  const tx = builder.setTimeout(TX_TIMEOUT_SECONDS).build();

  // Both: relayer for the tx envelope + its own ops, recipient for its ops.
  tx.sign(relayer, recipient);

  const res = await submit(tx);

  const relayerAfter = await nativeBalanceOf(srv, relayer.publicKey());

  return {
    recipientPublicKey: recipient.publicKey(),
    amount: balance.amount,
    asset: balance.asset,
    txHash: res.hash,
    operations: opNames,
    feeChargedStroops: String(res.fee_charged ?? ''),
    relayerSpentXlm: (Number(relayerBefore) - Number(relayerAfter)).toFixed(7),
  };
}

// ---------------------------------------------------------------------------
// 3. reclaim
// ---------------------------------------------------------------------------

/**
 * Sender pulls the money back. Only succeeds once the deadline predicate on
 * the sender's claimant has become satisfiable.
 */
export async function reclaim({ balanceId }) {
  if (!balanceId) throw new Error('balanceId is required');
  const sender = senderKeypair();
  const srv = server();

  const senderAccount = await srv.loadAccount(sender.publicKey());
  const tx = new TransactionBuilder(senderAccount, {
    fee: FEE_PER_OP(),
    networkPassphrase: NETWORK_PASSPHRASE(),
  })
    .addOperation(Operation.claimClaimableBalance({ balanceId }))
    .setTimeout(TX_TIMEOUT_SECONDS)
    .build();

  tx.sign(sender);
  const res = await submit(tx);
  return { txHash: res.hash, feeChargedStroops: String(res.fee_charged ?? '') };
}

// ---------------------------------------------------------------------------
// 4. getClaimStatus
// ---------------------------------------------------------------------------

/**
 * pending  -> the balance entry still exists on the ledger
 * claimed  -> gone, and the claiming op's source was NOT the sender
 * reclaimed-> gone, and the claiming op's source WAS the sender
 * missing  -> gone, and we cannot find any claim op for it
 */
export async function getClaimStatus({ balanceId }) {
  if (!balanceId) throw new Error('balanceId is required');
  const srv = server();

  try {
    const b = await srv.claimableBalances().claimableBalance(balanceId).call();
    return {
      state: 'pending',
      amount: b.amount,
      asset: b.asset,
      claimants: (b.claimants ?? []).map((c) => ({
        destination: c.destination,
        predicate: c.predicate,
      })),
      sponsor: b.sponsor,
      lastModifiedLedger: b.last_modified_ledger,
    };
  } catch (err) {
    // Only a genuine 404 means the entry is gone. A network blip or a
    // malformed id must NOT be silently reported as 'missing' — a payments
    // UI would show "claimed" for money that is still sitting there.
    const isGone = err?.response?.status === 404 || err?.name === 'NotFoundError';
    if (!isGone) throw err;
  }

  // Entry is gone. Horizon keeps the history, so ask who claimed it.
  const claimOp = await findClaimOperation(balanceId);
  if (!claimOp) {
    return { state: 'missing', amount: null, asset: null, claimants: [] };
  }

  let senderPublic = null;
  try {
    senderPublic = senderKeypair().publicKey();
  } catch {
    /* status is readable without the sender secret; we just cannot label it */
  }

  return {
    state: claimOp.source_account === senderPublic ? 'reclaimed' : 'claimed',
    amount: claimOp.amount ?? null,
    asset: claimOp.asset ?? null,
    claimants: [],
    claimedBy: claimOp.source_account,
    claimTxHash: claimOp.transaction_hash,
  };
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

/** Horizon reports assets as "native" or "CODE:ISSUER". */
export function parseHorizonAsset(s) {
  if (!s || s === 'native') return resolveAsset(null, null);
  const [code, issuer] = s.split(':');
  return resolveAsset(code, issuer);
}

async function nativeBalanceOf(srv, publicKey) {
  const acct = await srv.loadAccount(publicKey);
  return acct.balances.find((b) => b.asset_type === 'native')?.balance ?? '0';
}

/**
 * Horizon exposes /claimable_balances/{id}/operations. If that route is
 * unavailable we degrade to 'missing' rather than guessing.
 */
async function findClaimOperation(balanceId) {
  const url = `${HORIZON_URL().replace(/\/$/, '')}/claimable_balances/${balanceId}/operations?order=desc&limit=20`;
  try {
    const r = await fetch(url);
    if (!r.ok) return null;
    const body = await r.json();
    const records = body?._embedded?.records ?? [];
    return records.find((o) => o.type === 'claim_claimable_balance') ?? null;
  } catch {
    return null;
  }
}
