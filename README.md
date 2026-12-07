# Courier

**Payments that don't wait for a wallet.**

Send money to someone who has no wallet, no Stellar account and no XLM. They get a link,
they open it, and the money is theirs. If they never open it, it comes back to you.

Built on Stellar for the **Stellar India Launchpad, Cohort 2** (15–30 December 2026).

---

## Why this is possible on Stellar and awkward everywhere else

Three native ledger operations do the work, with no smart contract to deploy or audit:

| Operation | What it gives us |
| --- | --- |
| **Claimable balances** (CAP-23) | Value can be addressed to a public key that does not exist on the ledger yet. The recipient's account and trustline are only checked when they claim. |
| **Sponsored reserves** | Their account is created with a starting balance of **zero** — Courier pays the reserve, and gets it back when the balance is claimed. |
| **Claim predicates** | The sender is listed as a second claimant behind a time condition, so unclaimed money returns automatically. Nothing is ever stranded. |

On Ethereum this is an escrow contract you write and audit. On Solana you cannot send to
someone at all until a rent-funded token account exists.

## How a claim actually works

The recipient has no account, so they cannot be the transaction source and cannot pay fees.
One transaction, sourced and paid for by the relayer, carries operations with explicit sources:

```
1. BeginSponsoringFutureReserves(recipient)   source: relayer
2. CreateAccount(recipient, startingBalance 0) source: relayer
3. ChangeTrust(asset)                          source: recipient   (non-native assets only)
4. EndSponsoringFutureReserves()               source: recipient
5. ClaimClaimableBalance(balanceId)            source: recipient
```

Signed by the relayer and by the recipient key that the claim link carries.

## Layout

```
courier/
  stellar/   Reference transaction engine. Creates, claims and reclaims against testnet.
  app/       The product. Three screens: send, claim, and /try — plus the server-side
             port of the engine it actually runs on. See app/README.md.
```

There is deliberately **no landing page** — you arrive directly in the product, with a
first-run modal explaining the three steps on top of it.

`app/` does not import `stellar/`: Vercel deploys with Root Directory `app`, so the
engine is ported into `app/src/server/stellar.ts`. Change the mechanic in both.

## Try it yourself

`/try` is a faucet that runs through the real product. Landing on it creates a fresh
claimable balance out of Courier's testnet float and walks you through the recipient
flow with it. Capped per visitor and per day, with the relayer's spendable balance as
the backstop.

## Status

Testnet, native XLM. Not audited. Not for real money yet.

## Security notes

- The claim link and its passphrase are **separate**, and not merely checked separately:
  the recipient's Stellar account is derived from both halves together with scrypt, the
  link half riding in the URL fragment so it never reaches a server log. A leaked link
  alone cannot claim, and a leaked passphrase alone cannot claim. Full derivation in
  `app/src/server/derive.ts`.
- Sponsoring reserves and fees for strangers is a drainable surface; the public endpoints
  carry per-IP caps, a global daily cap, and a float floor read off the ledger.
- `.env` is git-ignored. Never commit a relayer secret, and never give a Stellar
  environment variable a `NEXT_PUBLIC_` prefix.

## Licence

MIT.
