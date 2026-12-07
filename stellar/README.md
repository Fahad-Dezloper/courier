# Courier — Stellar transaction engine

Send money to someone who has **no wallet, no Stellar account and no XLM**.

This package is the transaction layer only. It has no UI and no server; it
exposes four functions and a set of npm scripts that prove each of them against
Stellar **testnet** with real transaction hashes.

Everything in the Proof section below was executed, not designed.

---

## The problem

On Stellar, an address is not an account. To hold anything, an account must
exist on the ledger, and creating one costs a base reserve. To hold a non-XLM
asset it also needs a trustline, which costs another reserve. And to submit any
transaction at all it needs XLM to pay the fee.

So a recipient who has never touched crypto is in a deadlock: they cannot
receive money until they have an account, they cannot create an account without
XLM, and they cannot get XLM without an account.

## The mechanic

Two Stellar primitives, combined:

- **Claimable balances** (CAP-23) let a sender lock funds addressed to a public
  key that does not exist yet, with per-claimant predicates.
- **Sponsored reserves** (CAP-33) let one account pay another account's reserve
  requirements, inside a `BeginSponsoringFutureReserves` /
  `EndSponsoringFutureReserves` sandwich.

A **relayer** account sources and signs the redemption transaction, so the
recipient never needs a single stroop. The recipient's brand-new key signs only
the operations that must be theirs.

### Creating a claim

1. Generate a fresh keypair. Its **secret is the claim link**. The account is
   not funded and does not exist on the ledger.
2. The sender submits one `CreateClaimableBalance` with two claimants:
   - recipient public key, predicate `UNCONDITIONAL`
   - sender public key, predicate `NOT(BEFORE_ABSOLUTE_TIME(deadline))`
3. Return the balance id and the recipient secret.

The second claimant is **not optional**. Without it, a link that is never opened
destroys the money permanently — there is no other way to get it back.

### Claiming (the hard part)

One transaction, **sourced by the relayer**, with explicit per-operation source
accounts:

| # | Operation | Source | Notes |
|---|-----------|--------|-------|
| 1 | `BeginSponsoringFutureReserves(sponsoredId = recipient)` | relayer | opens the sandwich |
| 2 | `CreateAccount(destination = recipient, startingBalance = "0")` | relayer | `"0"` is legal only because it is sponsored |
| 3 | `ChangeTrust(asset)` | **recipient** | non-native assets only |
| 4 | `EndSponsoringFutureReserves()` | **recipient** | closes the sandwich |
| 5 | `ClaimClaimableBalance(balanceId)` | **recipient** | the money lands |

Signed by **both** the relayer and the recipient keypair. Two signatures, one
transaction, atomic: if the claim fails, the account creation rolls back too.

Operations 1, 3 and 4 are skipped when they are not needed — a repeat payee who
already has an account and a trustline gets a single-operation transaction. The
engine queries Horizon first and builds the minimum transaction.

### Reclaim

After the deadline, the sender submits a plain `ClaimClaimableBalance`. Before
the deadline the ledger refuses it with `op_cannot_claim`. Both are proven below.

---

## API

The shapes the UI imports. These are stable.

```js
createClaim({ amount, assetCode?, assetIssuer?, expiresInHours, recipientPublicKey? })
  -> { balanceId, recipientSecret, recipientPublicKey, claimUrl,
       txHash, expiresAt, feeChargedStroops, asset }

claimFunds({ recipientSecret, balanceId })
  -> { recipientPublicKey, amount, asset, txHash,
       operations, feeChargedStroops, relayerSpentXlm }

reclaim({ balanceId })
  -> { txHash, feeChargedStroops }

getClaimStatus({ balanceId })
  -> { state: 'pending'|'claimed'|'reclaimed'|'missing', amount, asset, claimants, ... }
```

Notes on the additions beyond the original spec:

- `recipientPublicKey` on `createClaim` is optional. Supply it to pay a key you
  already know (repeat payee, or someone who gave you their Stellar address);
  then no secret is generated and `recipientSecret` / `claimUrl` come back
  `null`. Omit it for the no-wallet flow. This turned out to be necessary — a
  claimable balance is bound to a specific public key at creation, so there is
  otherwise no way to pay a known address through the same code path.
- `claimFunds` returns `operations`, the actual list it built, so a caller can
  see whether the sandwich was needed.
- Omitting `assetCode`/`assetIssuer` means native XLM.

The claim secret is placed after the URL `#`, so it stays in the browser and
never reaches a server access log.

---

## Running it

```bash
npm install
npm run setup          # creates + friendbot-funds a testnet relayer and sender, writes .env
npm run demo           # happy path, native XLM
npm run issue-asset    # issues a test asset (CRRD) to the sender
npm run demo:asset     # happy path with a sponsored trustline
npm run demo:reclaim   # reclaim path, incl. the pre-deadline refusal
npm run edge           # 9 assertions over the failure modes
npm run cost           # real cost per recipient, from live ledger params
npm run probe:reserve  # measures what an outstanding claim locks up
npm run status  -- <balanceId>
npm run verify  -- <accountId|txHash> ...   # reads raw Horizon, bypassing this engine
```

Config comes from `.env` (see `.env.example`); process env overrides it.
`.env` is written mode `600` and is in `.gitignore`. **Testnet keys only — never
commit a real secret.**

`node` cannot be invoked directly in this sandbox, which is why every entry
point is an npm script.

---

## Proof

Executed against testnet (`Test SDF Network ; September 2015`), Horizon
`https://horizon-testnet.stellar.org`. Open any of these on
`https://stellar.expert/explorer/testnet/`.

Relayer `GBW4PABVMM5BKNLUR2CQQ55Z7ID6FBQTUQ546LUJSAQN7D7YIZJEWCYF`
Sender  `GANVV3ISIUBC5VUHOVSF65KSGCNN7F6HL5CZZM74BY6KKBZJEJ57DVEZ`

### Native XLM, 12.5 XLM

| | |
|---|---|
| create | `e4f559befb6daa2808dfb1af275b92eba9fc599ddfae6e079e53b24294b7cb9f` |
| claim | `30fd967b535ca23fda9e2461c5e115df74599f15f89db95cabe4dbd546148d43` |
| balance id | `0000000087ea19a6cb74afe63cf6e40d878ea62e891ae7abc0f6c80a4cd411483233862e` |
| recipient | `GAZ7SBE3DNLFNHL4XAX4K6PLWH5RQ3XXH3RMSTXVDEE47GKKH5GN36DJ` |

The recipient returned HTTP 404 from Horizon before the claim and holds
12.5 XLM after it, `sponsor` = the relayer, `num_sponsored` = 2. The claim
transaction has 4 operations, 2 signatures, `fee_charged` 400 stroops.

### Custom asset CRRD, 25.5 units (sponsored trustline)

Issuer `GAQ6BYIC2Q7PFZ2NJ2B3F34CAAVZABBRFFNMDUIWR3UY7THFINGND2QW`

| | |
|---|---|
| create | `54610413597f113b5e03c9db9ba07cb8ecb0140b814790f22e91c157d959b0da` |
| claim | `de85f3c88356fa53e2b7329f4dfed241f8e613f3baf1e5a0aa760a4c11d754d3` |
| balance id | `00000000fb955b2a8e9b7e55c880fb089fa3b8e6fbff588bc1699283d987f1969a3f60cd` |
| recipient | `GBFAXDFHGHE4SRKS6STJDHFQF6R6A22JG26IATLS5WEFCZVJ7DQ43QIK` |

5 operations, 2 signatures, 500 stroops. The recipient holds 25.5 CRRD on a
relayer-sponsored trustline and **0.0000000 XLM**.

### Reclaim

| | |
|---|---|
| create (20s deadline) | `9eb1251f2260b027a5365499faefefa9072cb619da8354e73821f166bc11d228` |
| reclaim after deadline | `b4ec6336ca4d0be7e206f1e8b1537e9a917b9a2288e3a20701e776312162c449` |
| balance id | `00000000a5ced36cd3f6e24d1e6d834f9ff373074a91213a2b4720f2b81c4b39a2489c57` |

The pre-deadline attempt was refused with
`{"transaction":"tx_failed","operations":["op_cannot_claim"]}`.
`getClaimStatus` then reported `reclaimed`, distinguished from `claimed` by the
claiming operation's source account.

---

## What one recipient actually costs

Two different numbers, and conflating them will wreck a treasury model.

**Spent, unrecoverable** — the transaction fee, at the network minimum of
100 stroops per operation:

- XLM recipient: 4 ops = **400 stroops = 0.00004 XLM**
- Asset recipient: 5 ops = **500 stroops = 0.00005 XLM**

**Locked, recoverable** — sponsored base reserves. These stay in the relayer's
`balance` but raise its *minimum* balance, so they cannot be re-sent. Measured,
not assumed, by watching `num_sponsoring`:

- a sponsored account entry raises `num_sponsoring` by **2** → **1.0 XLM** locked
- a sponsored trustline raises it by **1** more → **0.5 XLM** locked

So onboarding one recipient costs **0.00004 XLM spent + 1.0 XLM locked** for
XLM, or **0.00005 XLM spent + 1.5 XLM locked** for an asset. The lock is
released when the recipient merges the account or removes the trustline, or when
the relayer revokes the sponsorship.

There is a **third** cost that is easy to miss: every *outstanding* claim locks
**1.0 XLM of the sender's own spendable balance** while it is pending
(`num_sponsoring` +2 on the sender), released on claim or reclaim. This is
denominated in XLM **regardless of the claim's asset** — measured identically
for a native claim and a CRRD claim. A sender dispatching USDC still needs spare
XLM, 1.0 per concurrent unclaimed link.

At 0.5 XLM base reserve, a relayer float of 1,000 XLM supports roughly 1,000
simultaneously-live XLM recipients.

---

## What will bite on mainnet but not on testnet

1. **The asset recipient has 0 XLM and is a dead end.** They hold the asset but
   can never submit a transaction, because they cannot pay a fee. Testnet hides
   this because every demo ends at the claim. In production the relayer must
   either fee-bump every subsequent transaction the recipient signs, or
   `CreateAccount` with a small real starting balance. Decide which before the
   UI ships; it changes the per-recipient cost by orders of magnitude.
2. **Surge pricing.** Testnet charges the 100-stroop minimum basically always.
   Mainnet fees spike, and a transaction submitted with too low a `FEE_PER_OP`
   is dropped. Read `/fee_stats` and bid a percentile, and wrap submissions in a
   fee-bump transaction so the fee can be raised without re-signing. `FEE_PER_OP`
   is already configurable for this; the percentile logic is not written yet.
3. **Friendbot does not exist on mainnet.** `npm run setup` is testnet-only. The
   relayer and sender must be funded and key-managed for real — the relayer is a
   hot wallet whose key signs every redemption, which makes it the single most
   attractive target in the system. It should be an HSM/KMS signer, and it should
   hold only the float it needs.
4. **`AUTH_REQUIRED` assets break the single-transaction design.** This is
   measured, not predicted — see the section below. It is the most important
   finding in this package.
5. **Claimable balance ids are not addresses.** The id is derived from the
   creating transaction, so it cannot be computed before submission — which is
   why `createClaim` has to parse it back out of the result XDR. Any UI that
   wants a link before submission is out of luck.
6. **The link is a bearer secret.** Whoever opens it takes the money; there is no
   recovery and no chargeback. An unencrypted channel (SMS, email) is a real
   leak. Expiry is the only mitigation in the current design.
7. **Horizon's `/claimable_balances/{id}/operations` is how `getClaimStatus`
   distinguishes `claimed` from `reclaimed`.** That depends on Horizon's history
   retention. On an ingestion node with a short retention window, a resolved
   claim degrades to `missing`. Do not build accounting on it; record claim
   outcomes in your own database at submission time.
8. **Deadlines are ledger close times, not wall clock.** `NOT(BEFORE_ABSOLUTE_TIME)`
   is evaluated against the close time of the ledger that includes the
   transaction, so a reclaim submitted at the deadline can still fail. Build in
   slack; the reclaim demo waits 12 extra seconds for exactly this reason.
9. **Sequence numbers serialize the relayer.** Every claim consumes the relayer's
   sequence number, so concurrent redemptions collide under one relayer account.
   Use a pool of relayer accounts, or a channel-account pattern, before any real
   throughput.

---

## The `AUTH_REQUIRED` finding (`npm run probe:auth`)

The design above is correct for permissionless assets. It **fails** for assets
whose issuer sets `AUTH_REQUIRED`, which includes many anchors and regulated
stablecoins. Proven on testnet with a purpose-built `AUTHREQ` asset, issuer
`GAO34Y7XSHPGBVDZZVZFUDF5TUIIPTB7W474C3TD4MCGMVVW46QH2MES`:

- `createClaim` **succeeds** — tx
  `58787b48303f6f1478fe8e7bb3d9d51ba7fdce619ae58a8e854d978ea6f5914f`.
  An `AUTH_REQUIRED` asset can be locked into a claimable balance normally, so
  nothing warns you at send time.
- `claimFunds` **fails**:
  `["op_success","op_success","op_success","op_success","op_not_authorized"]`

  Operations 1–4 pass. `ChangeTrust` happily creates the trustline, but it is
  created *unauthorized*, so `ClaimClaimableBalance` is rejected with
  `op_not_authorized`. Because the transaction is atomic the whole thing
  reverts — Horizon confirmed the recipient account **does not exist**
  afterwards. The claim link is a dud and nothing on the sender's side
  indicates why.

The remedy costs the atomicity that makes the current design nice. It takes
three transactions and a third party:

1. relayer creates the account and the sponsored (unauthorized) trustline —
   `43b526b153602db6ca84a159c9634ed91e0bfceb09a0f9be71b56924ba590973`
2. **the issuer** authorizes that trustline with `SetTrustLineFlags` —
   `307a50b479798c6439b4cda1eb10a28c2cffea1c63af83a08d0181a802d88bc7`
3. the claim is retried and succeeds, now a single operation —
   `9b3e26eb0c3db9dc434105795bdd5bc40a077f81683a2956f2f9f5202b76e091`

Recipient `GCYMLRMCYSIN5JUJ6CMX2XGSSHCMJX6UVXVMQUJX2X3HN7V4I2QAAW7I` ends up
holding 10 AUTHREQ with `is_authorized: true`.

What this means for Courier:

- Step 2 is **not ours to perform**. It needs the issuer's signature, so for a
  real anchor it means an API call, and usually a SEP-12 KYC record for the
  recipient first. A human step lands in the middle of the claim.
- So the product must branch on the asset. Before accepting a send, read the
  issuer's flags (`/accounts/{issuer}` → `flags.auth_required`) and either
  refuse the asset, or route it through the slower authorize-then-claim flow
  with an honest "pending approval" state in the UI.
- `claimFunds` currently surfaces this only as a raw `op_not_authorized`. It
  should detect `auth_required` up front and fail at `createClaim` time with a
  clear error, rather than producing a link that cannot be redeemed. **Not yet
  implemented.**
- The good news, read from **mainnet** Horizon rather than from memory
  (`HORIZON_URL=https://horizon.stellar.org npm run verify -- <issuer>`):
  Circle's USDC issuer `GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN`
  has `auth_required=false`, so the obvious launch asset works on the fast
  atomic path.
- It also has `auth_revocable=true`. Circle can de-authorize an individual
  trustline after the fact, which would strand an already-delivered balance.
  That is a policy risk, not a code bug, but it belongs in the risk register.
- `npm run verify` now prints issuer flags and warns on `auth_required`, so this
  check takes one command per asset. Do it for every asset before listing it.

---

## Layout

```
src/config.js        env + Horizon client + asset resolution
src/index.js         the four functions
scripts/setup.js     testnet relayer + sender, friendbot funded
scripts/issue-asset.js  test asset for the trustline path
scripts/demo.js      happy path (--asset for the non-native variant)
scripts/demo-reclaim.js reclaim, incl. the pre-deadline refusal
scripts/edge-cases.js   failure modes, with assertions
scripts/cost.js      per-recipient cost from live ledger params
scripts/probe-reserve.js  measures the sender-side lock
scripts/status.js    getClaimStatus CLI
scripts/verify.js    raw Horizon reads + issuer flag check, independent of src/
scripts/probe-authrequired.js  the AUTH_REQUIRED failure and its remedy
```

## Known gaps

Honest list of what is not done, so nothing here reads as more finished than
it is.

- No `auth_required` pre-check in `createClaim`. The engine will happily mint a
  link that cannot be redeemed. This is the first thing to fix.
- No fee-stats percentile bidding and no fee-bump wrapper, so mainnet surge
  pricing will drop transactions.
- One relayer account, so redemptions serialize on its sequence number. No
  relayer pool or channel accounts.
- `getClaimStatus` leans on Horizon history to tell `claimed` from `reclaimed`.
  Record outcomes in your own store instead.
- Asset recipients land with 0 XLM and cannot transact onward without the
  relayer fee-bumping for them. Unresolved product decision, not a bug.
- No automatic sponsorship revocation, so locked reserves accumulate on the
  relayer until recipients clean up after themselves (which they will not).
- `reclaim` does not check the deadline client-side before submitting, so it
  burns a fee to learn it was early.
