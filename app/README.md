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

The mark, then one box, then a link to the pitch. Inside the box, tabs choose
how you send: **Link** (the working path) and **X** (a handle, not switched on
yet, but the tab and its field are real). Enter an amount, press **Get
started**, get back a claim link **and a separate passphrase**. The passphrase
is deliberately not part of the URL, so a leaked link on its own is not a loss.

There is no history on this screen and no demo controls in the UI.

The pitch modal opens on arrival, before the visitor touches the product, and
is remembered in `localStorage` under `courier.seenPitch.v1`. Every
`localStorage` access in this app is wrapped in `try/catch`, because it throws
outright in some private-browsing modes. Once it has been dismissed, the
standing pitch link under the box takes on a dashed, raised treatment so a
visitor who skipped it still notices it.

`PITCH_HREF` in `src/components/PitchModal.tsx` is the single place the deck is
linked from. It points at `/pitch` and carries a TODO: swap it for the hosted
deck.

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
stub: `listSentLinks()` (no longer rendered anywhere), `buildClaimUrl()`,
`getSenderLabel()` /
`setSenderLabel()`, and a `mock` object (`forceError`, `seed`,
`addExpiredSentLink`, `reset`). Nothing on a happy path depends on `mock`.

The mock generates real-shaped values so nothing changes when the engine lands:
balance ids are 72 hex characters with the `00000000` type prefix, tx hashes
are 64 hex characters, and recipient keys are `G…` 56 characters. Every call
has 400–1100 ms of artificial latency.

### Exercising the error states

The demo controls are gone from the UI, but the seeded links are still there.
Open them directly:

```
/claim/demo-waiting   /claim/demo-claimed   /claim/demo-expired
/claim/demo-returned  /claim/demo-missing-link
```

The passphrase for every demo link is `amber-lantern-24`. `mock.forceError`,
`mock.addExpiredSentLink` and `mock.reset` are still exported from
`src/lib/courier.ts` for use from the console.

## Theme

**Monochrome: black, white and grey only.** Every colour is a custom property
on `:root` in `src/app/globals.css`, so colour can be reintroduced from one
block. The token *names* still describe their role, so nothing downstream has
to change when they stop being grey:

```
--paper #F2F2F2   --card #FFFFFF   --ink #0F0F0F   --muted #6B6B6B
--line  #E2E2E2   --kraft #B9B9B9  --stamp #0F0F0F --delivered #0F0F0F
```

`--stamp` is the primary accent, `--delivered` the positive one, `--kraft` the
hairline accent. Corners are small and uniform (`--r-sm` 4px through `--r-xl`
6px). The page's paper tooth is a CSS dot grid whose spacing is `--dot-gap`
(22px: texture, not mesh).

Dark mode is defined under `@media (prefers-color-scheme: dark)` guarded by
`:root:not([data-theme="light"])`, with a `:root[data-theme="dark"]` override
for an explicit toggle. `--ink-on-accent` flips with the theme so the accent
buttons stay legible in both: white on near-black in light, near-black on
near-white in dark.

The mark is `public/courier-mark-4k.png` with `courier-mark-4k-white.png` for
dark mode, swapped by the `.mark-light` / `.mark-dark` rules rather than by a
filter. It is rendered at a fixed height with `width: auto`, never stretched.

Type is Figtree via `next/font`. Every amount carries `.num`
(`font-variant-numeric: tabular-nums`). Layout is mobile-first — most claims
are opened on a phone from a chat app.
