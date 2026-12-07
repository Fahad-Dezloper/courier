# Courier — product interface

Send money as a link. The person who opens it has never used crypto, has no
wallet and arrived from a WhatsApp message.

This package is the **interface only**. The Stellar engine lives in
`../stellar/` and is owned separately; everything here talks to it through one
module, `src/lib/courier.ts`, which is currently a mock.

## Run it

```bash
npm install
npm run dev        # http://localhost:3300
```

| command             | what it does                                  |
| ------------------- | --------------------------------------------- |
| `npm run dev`       | dev server on **port 3300**                   |
| `npm run build`     | production build                              |
| `npm run start`     | serve the production build on port 3300       |
| `npm run typecheck` | `tsc --noEmit`                                |
| `npm run lint`      | eslint                                        |

`node` is blocked when invoked directly in this environment. Everything goes
through `npm run`.

A preview config is at `.claude/launch.json`, and a `courier` entry was added
to the repo-root `.claude/launch.json` so the Browser pane can start it.

## The two screens

There is **no landing page**. You land in the working product, the way
swish.cash does.

### `/` — Send

Enter an amount, press send, get back a claim link **and a separate
passphrase**. The passphrase is deliberately not part of the URL, so a leaked
link on its own is not a loss. Below the composer is the list of links you have
created with their state (Waiting / Claimed / Returned / Expired) and a
**Reclaim** button once a link has expired.

A first-run modal sits on top of the live product and explains the three steps.
It is dismissible and remembered in `localStorage` under
`courier.seenIntro.v1`. Every `localStorage` access in this app is wrapped in
`try/catch`, because it throws outright in some private-browsing modes.

### `/claim/[id]` — Claim

The important screen. It shows who sent it, how much, and one button. No
wallet, seed phrase, testnet, trustline or address appears anywhere on the
happy path. Type the passphrase, press collect, and the success state links out
to the transaction.

Handled states: waiting, already claimed, expired, returned to sender, link not
found, wrong passphrase, and backend unreachable.

## Swapping in the real Stellar engine

`src/lib/courier.ts` is the only file that needs to change. It exports exactly
these four functions, and no UI file imports anything Stellar-shaped:

```ts
createClaim({ amount, expiresInHours }) -> { balanceId, claimUrl, passphrase, txHash }
claimFunds({ balanceId, passphrase })   -> { recipientPublicKey, amount, txHash }
reclaim({ balanceId })                  -> { txHash }
getClaimStatus({ balanceId })           -> { state, amount, expiresAt, senderLabel }
```

Failures are thrown as `CourierError` with a `code` the UI already renders
differently:

`not_found` · `bad_passphrase` · `already_claimed` · `already_reclaimed` ·
`expired` · `not_expired_yet` · `network`

The mock also exports a few conveniences the real implementation can keep or
stub: `listSentLinks()`, `buildClaimUrl()`, `getSenderLabel()` /
`setSenderLabel()`, and a `mock` object (`forceError`, `seed`,
`addExpiredSentLink`, `reset`). Nothing on a happy path depends on `mock`.

The mock generates real-shaped values so nothing changes when the engine lands:
balance ids are 72 hex characters with the `00000000` type prefix, tx hashes
are 64 hex characters, and recipient keys are `G…` 56 characters. Every call
has 400–1100 ms of artificial latency.

### Exercising the error states

Open **Demo controls** at the bottom of `/`. It carries a link to every
claim-screen state, a **Fail every call** toggle (sticky, so React's
development double-invoke cannot swallow it), **Add expired link** to exercise
Reclaim without waiting a day, and **Clear links**.

The passphrase for every demo link is `amber-lantern-24`.

## Theme

Postal and paper, warm rather than clinical. Every colour is a custom property
on `:root` in `src/app/globals.css`, so the product retunes from one block:

```
--paper #FAF8F3   --card #FFFDF8   --ink #1A1917   --muted #78746C
--line  #E5E0D6   --kraft #D9CDB8  --stamp #B23A2E --delivered #2F7D4F
```

Dark mode is defined under `@media (prefers-color-scheme: dark)` guarded by
`:root:not([data-theme="light"])`, with a `:root[data-theme="dark"]` override
for an explicit toggle. `--ink-on-accent` flips with the theme so the stamp-red
and delivered-green buttons stay legible in both.

Type is Figtree via `next/font`. Every amount carries `.num`
(`font-variant-numeric: tabular-nums`). Layout is mobile-first — most claims
are opened on a phone from a chat app.
