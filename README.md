<p align="center">
  <img src="app/public/og.png" alt="Courier — send money to anyone, even if they have nothing" width="760">
</p>

<h3 align="center">Money that reaches people, not addresses.</h3>

<p align="center">
  <a href="https://www.courier.cash"><b>courier.cash</b></a> ·
  <a href="docs/">Docs</a> ·
  <a href="LICENSE">MIT</a>
</p>

<p align="center">
  <em>Open source, built on Stellar. No smart contract, no custody, no account for the recipient.</em>
</p>

---

Send money to someone who has **no wallet, no app and no Stellar account**. They get a
link, they open it, and the money is theirs. If they never open it, it comes back to you,
on its own, with no server and no cron job watching the clock.

The sender connects their own wallet, and the claim is created out of their own account
and signed in their own wallet. Courier holds no key that can spend anybody's money.

There is no smart contract here. Three operations that have been in the Stellar protocol
since 2020 do the whole job.

## The problem

Every chain can move money to someone who is *ready*. Almost nobody is ready.

Today a first-time recipient has to install an app for a $20 transfer, keep twelve words
safe with no reset and no support, and hold a second token to pay the fee on the first.
One wrong character in a 56-character address and the money is gone. Meanwhile the old
way costs 6.36% to send $200 and it arrives.

On Stellar specifically, the payout rails are already built and almost nobody reaches
them: **480,000 MoneyGram cash points across 170+ countries**, and **$29m** has gone
through them since 2021. Consumer payments on Stellar average **$15**. That is exactly
the size where "install a wallet first" kills the transfer.

<sub>Figures from Allium's report with the Stellar Development Foundation, data through 30 September 2026, and stellar.org.</sub>

## How it works

| | | |
|:--:|:--:|:--:|
| <img src="app/public/01-send.png" width="260"> | <img src="app/public/02-claim.png" width="260"> | <img src="app/public/03-done.png" width="260"> |
| **1 · You send** | **2 · They open it** | **3 · It is theirs** |
| Pick an amount. Share the link. | No app, no seed phrase. | Their own Stellar account, opened by the claim. |

The recipient ends up holding a real Stellar account whose only signer is the account
itself. Courier is not a signer and cannot move the money.

Or address it to an **X handle** instead of a link. The claim is then addressed to a key
derived from the handle itself, the recipient proves the handle by signing in with X, and
only that account can collect it — whoever else has the link. There is no database behind
it: the derivation is the binding, and the ledger is the inbox. The mechanism, including
what the operator can and cannot do, is in
[`docs/send-to-x.mdx`](docs/send-to-x.mdx).

## Why this is possible on Stellar and awkward everywhere else

| Operation | What it gives us |
| --- | --- |
| **Claimable balances** ([CAP-23](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0023.md)) | Value can be addressed to a public key that does not exist on the ledger yet. The recipient's account and trustline are only checked when they claim. |
| **Sponsored reserves** ([CAP-33](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0033.md)) | Their account is created with a starting balance of **zero**. Courier pays the reserve and gets it back when the balance is claimed. |
| **Claim predicates** | The sender's own wallet is a second claimant behind a time condition, and Courier a third a day later, so unclaimed money comes back whether or not the sender ever returns. Nothing is ever stranded. |

On Ethereum this is an escrow contract you write, deploy and audit. On Solana you cannot
send to someone at all until a rent-funded token account exists.

### The claim transaction

The recipient has no account, so they cannot be the transaction source and cannot pay the
fee. One transaction, sourced and paid for by the relayer, carries operations with
explicit sources:

```
1. BeginSponsoringFutureReserves(recipient)    source: relayer
2. CreateAccount(recipient, startingBalance 0) source: relayer
3. ChangeTrust(asset)                          source: recipient   (non-native assets only)
4. EndSponsoringFutureReserves()               source: recipient
5. ClaimClaimableBalance(balanceId)            source: recipient
```

Signed by the relayer and by the recipient key that the claim link carries.

### When the network has a bad minute

Stellar accepts one transaction per account per ledger. A link people share spreads in
bursts, so concurrent requests are the normal case rather than the edge case, and Courier
began with one sender and one relayer. Measured on testnet, four simultaneous sends
produced **one** success and three `tx_bad_seq` failures.

Four things sit between that and the person holding the phone:

| | |
| --- | --- |
| [`channels.ts`](app/src/server/channels.ts) | A transaction's source account supplies the sequence number and pays the fee; every operation inside it may name a source of its own, and an operation source consumes no sequence number. So the envelope is sourced from a **channel** — an account holding a few XLM for fees and nothing else — while the money still leaves the sender and the relayer still sponsors the reserve. Each channel is another send that fits in the same ledger. |
| [`sequence.ts`](app/src/server/sequence.ts) | One turn per account at a time, so two requests never read the same sequence number. Channels are what make that cheap: the queue now forms on accounts worth nothing rather than on the float. |
| [`retry.ts`](app/src/server/retry.ts) | Decides what a failure means. A stolen sequence number or a fee below a surge is rebuilt and resent; a judged failure is reported as-is. Pure, no I/O, and unit-tested, because none of these branches can be reached by hand. |
| reconciliation | A submission that times out is resolved by looking its hash up on the ledger, never by building a second envelope. Rebuilding after a timeout is how a payment engine pays twice. |

Measured end to end, through the product's own HTTP API, against testnet:

| Concurrent sends | Succeeded | Wall clock | Ledgers used |
| --- | --- | --- | --- |
| 4, one shared account | 1 of 4 | 36.7s | — |
| 4, queued on one account | 4 of 4 | 22.3s | 4 |
| 4, across 8 channels | 4 of 4 | 5.3s | 1 |
| 8, across 8 channels | 8 of 8 | 6.9s | **1** |

Eight channels, eight transactions, one ledger. A send signed by the sender's own wallet
is sourced from their own account and needs no channel at all — their sequence number,
their fee — so channels now carry the claims and returns the relayer sources itself. The
one-per-ledger limit has not moved; it applies to accounts that hold nothing worth
queueing for.

If a submission still cannot be settled, the answer is `submit_unconfirmed` — the one error
code in the product that does not say "nothing was moved", because it does not know.

Channels are optional and off by default: with `STELLAR_CHANNEL_SECRETS` empty, sends queue
on the funded accounts instead, one per ledger. Both configurations are covered by
`npm run e2e`. Mint a set with `npm run setup:channels` and check them with `npm run float`.

## Try it yourself

[**courier.cash**](https://www.courier.cash) is the product, not a demo of it: connect a
wallet, send, and it creates a real claimable balance on Stellar and hands you the link and
the passphrase to pass on. Takes about thirty seconds on a phone. You need a Stellar wallet
with a little XLM in it — Freighter, Lobstr or Albedo — because the money comes out of your
own account.

The send endpoint is capped per address, with the relayer's spendable balance read off the
ledger as a floor on what it will sponsor. What bounds the money, and why each bound is the
number it is, is in [`app/README.md`](app/README.md#what-bounds-the-money).

## Run it locally

```bash
cd app
npm install
npm run setup:testnet   # mints and funds a testnet relayer + test wallet, writes .env
npm run setup:channels  # optional: eight fee-paying channel accounts
npm run setup:x         # optional: what to register at X, and the two secrets it needs
npm run dev             # http://localhost:3300
```

`npm run e2e` is the one worth running. It drives the app's own HTTP API and checks every
claim against raw Horizon rather than against the API's own answers, printing transaction
hashes you can open on stellar.expert. `npm run e2e:x` is the same proof for the X handle
path. `npm test` is the fast half: Node's own test runner
over the submission policy and the account queue, no network and no keys. Full command
list and architecture notes in [`app/README.md`](app/README.md).

## Layout

```
courier/
  stellar/   Reference transaction engine. Creates, claims and reclaims against testnet.
  app/       The product. Two screens — send and claim — plus the server-side
             port of the engine it actually runs on.
  docs/      Mintlify documentation sources.
  brand/     The mark, the share card and their sources.
```

There is deliberately **no landing page**. You arrive directly in the product.

`app/` does not import `stellar/`: Vercel deploys with Root Directory `app`, so the engine
is ported into `app/src/server/stellar.ts`. Change the mechanic in both.

## Security

- The claim link and its passphrase are **separate**, and not merely checked separately.
  The recipient's Stellar account is derived from both halves together with scrypt, the
  link half riding in the URL fragment so it never reaches a server log. A leaked link
  alone cannot claim, and a leaked passphrase alone cannot claim. Full derivation in
  [`app/src/server/derive.ts`](app/src/server/derive.ts).
- A wrong passphrase derives a valid but wrong key, which is rejected against the on-chain
  claimant list before anything is submitted, so guessing never costs a fee.
- **Courier never holds the money.** A claim leaves the sender's own account, signed in
  their own wallet; the server's only key is the relayer, which sponsors reserves and pays
  fees. It cannot send on anybody's behalf.
- The relayer co-signs a transaction a browser hands it, so that transaction is read
  operation by operation before the signature goes on — three operations in one order, the
  sponsorship aimed at the sender, the claimants exactly as prepared. Every refusal has a
  test that builds the envelope it refuses
  ([`stellar.inspect.test.ts`](app/src/server/stellar.inspect.test.ts)).
- Sponsoring reserves and fees for strangers is a drainable surface. The send endpoint
  carries a per-IP cap and a float floor read off the ledger.
- `.env` is git-ignored. Never commit a relayer secret, and never give a Stellar
  environment variable a `NEXT_PUBLIC_` prefix.

## Status

Stellar **mainnet**, native XLM. Not audited.

`STELLAR_NETWORK` chooses the network and the engine refuses to sign if Horizon's own
passphrase disagrees with it; it defaults to `public`, and `testnet` is for local
development and `npm run e2e`, which prove a change end to end without real money.

Sending to an X handle is built and proven end to end against testnet, and it is live only
where the deployment has an X app configured — `npm run setup:x` prints what to register.
Cashing out to local currency through SEP-24 anchors and passing a link onward are **not
built**. They are named here so nobody has to read the code to find that out.

## Contributing

Issues and pull requests are welcome. Before opening one:

```bash
cd app
npm run typecheck && npm run lint && npm test
```

`npm test` needs no network and no keys. `npm run e2e` needs a funded testnet pair —
`npm run setup:testnet` mints one. Never commit a `.env`, and never put a Stellar secret
behind a `NEXT_PUBLIC_` name; both are how a relayer gets drained.

Security problems go to the repository's private advisory form, not a public issue.

## Licence

[MIT](LICENSE). Use it, fork it, run your own.
