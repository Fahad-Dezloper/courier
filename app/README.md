# Courier — the product

Send money as a link. The person who opens it has never used crypto, has no
wallet and arrived from a WhatsApp message.

This package is the Next.js app **and** the server-side Stellar integration.
It is wired to real Stellar **testnet**: the screens here create, claim and
reclaim actual claimable balances. Nothing is mocked any more.

---

## Run it

```bash
npm install
npm run setup:testnet   # creates + friendbot-funds a relayer and a sender, writes .env
npm run dev             # http://localhost:3300
```

| command                | what it does                                              |
| ---------------------- | --------------------------------------------------------- |
| `npm run dev`          | dev server on **port 3300**                                |
| `npm run setup:testnet`| mints and funds a testnet relayer + sender, writes `.env`  |
| `npm run float`        | what the relayer and sender can actually spend             |
| `npm run e2e`          | end-to-end proof against the running server and testnet    |
| `npm run build`        | production build (see below before running it)             |
| `npm run typecheck`    | `tsc --noEmit`                                             |
| `npm run lint`         | eslint                                                     |

`node` is blocked when invoked directly in this environment, so everything is
an npm script.

`next build` and `next dev` write to the same `.next` directory, and building
while the dev server is up corrupts it. To check a production build without
taking the dev server down:

```bash
NEXT_DIST_DIR=.next-build npm run build
```

Vercel does not set that variable, so deployments build to `.next` as normal.

`npm run e2e` is the one that matters. It drives the app's own HTTP API, checks
every claim against raw Horizon rather than against the API's own answers, and
prints transaction hashes you can open on stellar.expert. It covers: create,
the recipient account's 404-then-funded transition, wrong passphrase, a
truncated link, the claim itself, claiming twice, the faucet's per-IP cap
tripping, and reclaim before and after the deadline.

---

## How it is put together

```
src/app/page.tsx            Send screen
src/app/claim/[id]/page.tsx Claim screen
src/app/try/page.tsx        The faucet: a stranger scans a QR and lands here

src/lib/courier.ts          The ONLY module the screens import. A browser
                            client for the routes below. Knows no Stellar.
src/lib/codes.ts            The error vocabulary, shared with the server.

src/app/api/claims/              POST   create a claim
src/app/api/claims/[id]/         GET    status, read off the ledger
src/app/api/claims/[id]/claim/   POST   redeem
src/app/api/claims/[id]/reclaim/ POST   sender takes it back
src/app/api/faucet/              GET    faucet state   POST  mint one

src/server/stellar.ts       The transaction engine
src/server/derive.ts        The split key: link half + passphrase half -> keypair
src/server/wordlist.ts      512 words, so four words are 36 bits
src/server/ratelimit.ts     Per-IP and global caps
src/server/config.ts        Every environment variable, read server-side only
```

Everything under `src/server/` begins with `import "server-only"`, so an
accidental import from a client component is a build error rather than a leaked
key. Nothing in `src/lib/` or `src/app/**/page.tsx` reads `process.env`, and
there is **no `NEXT_PUBLIC_` variable anywhere in this app**.

### The engine is adapted from `../stellar`

`courier/stellar/` is the reference implementation and its README carries the
full write-up of the mechanic, the measured costs, and the `AUTH_REQUIRED`
finding. `src/server/stellar.ts` is a port of it, not a rewrite: same
operations, same per-operation source accounts, same two-signature rule.

It is a port rather than an `import` for one reason — this app deploys to
Vercel with Root Directory `app`, so `../stellar` is outside the deployment
context and a `file:../stellar` dependency resolves to nothing in the build.
**If you change the mechanic, change it in both places.**

Deliberate differences from the reference engine:

- **Native XLM only.** No `changeTrust`, so no trustline operation and none of
  the `AUTH_REQUIRED` branch. That is the path the engine proved first.
- Config comes from `process.env`, never a `.env` file read at runtime.
- The recipient keypair is derived from the split key (below) rather than
  generated.
- `getClaimStatus` also reads the expiry out of the sender claimant's
  predicate, because the UI needs it and nothing else records it.

---

## The split key

The UI promises the recipient something specific: **a leaked link alone cannot
claim it, and a leaked passphrase alone cannot claim it.** That promise is kept
by deriving the recipient's Stellar account from both halves together.

A claim link looks like:

```
https://host/claim/<balanceId>#k=<linkKey>&from=<sender name>
```

- **link half** — 32 random bytes, base64url, in the URL **fragment**.
  Browsers never put a fragment on the wire, so it reaches `src/lib/courier.ts`
  and nothing else: no access log, no proxy, no `Referer`, no Vercel request
  log.
- **spoken half** — four words from a 512-word list, 36 bits, delivered in a
  different message.

Derivation, in `src/server/derive.ts`:

```
salt    = SHA-256( "courier/claim-key/v1" || rawBytes(linkKey) )
seed    = scrypt( password = normalise(passphrase), salt = salt,
                  dkLen = 32, N = 2^16, r = 8, p = 1 )     // 64 MiB, ~0.3-0.8 s
keypair = Keypair.fromRawEd25519Seed(seed)
```

The link half is the **salt**, not part of the password — the standard secret
salt / pepper construction. What that buys, in each direction:

- **Passphrase leaked, link not.** The attacker has a password and no salt, and
  the salt is 256 bits of randomness. There is nothing to brute force, and they
  do not know which balance id to aim at.
- **Link leaked, passphrase not.** The attacker can read the recipient public
  key straight off the ledger, so they can test guesses offline without
  touching this server. Their work is 512⁴ = 6.9 × 10¹⁰ scrypt evaluations at
  64 MiB each. Memory-hardness blunts GPUs, and a claim is open for hours or
  days before the sender can reclaim it. **This is the weaker direction**, and
  it is why the wordlist is 512 words and four long rather than the ten-word,
  three-token toy the mock shipped with.

Nothing derived is ever stored. A wrong passphrase derives a different, valid
keypair that simply is not on the balance's claimant list — which the server
checks with one Horizon read **before** submitting anything, so a guess never
costs a transaction fee.

Changing any constant in `derive.ts` invalidates every outstanding link, which
is what the `/v1` in the domain string is for.

---

## The faucet — `/try`

A visitor scans a QR on the pitch deck, lands on `/try`, and **a fresh
claimable balance is created for them out of Courier's own float**. The page
hands over the two things a real sender would have messaged them, and the
button drops them into `/claim/<id>` with nothing pre-filled but the link half.
They type the passphrase like anyone else.

Every visitor needs their own claim: a claimable balance can be claimed exactly
once, so a single link printed on a slide would work for exactly one person in
the room.

The page says plainly that this is Stellar testnet and the XLM has no value,
while being equally plain that the transactions, the accounts and the mechanism
are genuine.

A reload reuses the claim already issued to that tab (kept in `sessionStorage`)
instead of minting a second one.

### Caps

`/api/faucet` and `/api/claims` both spend float with no authentication in
front of them, so both are capped. Three layers, strongest last:

1. **per IP**, rolling window — `FAUCET_PER_IP_PER_DAY`,
   `COURIER_SEND_PER_IP_PER_HOUR`
2. **global**, rolling 24 hours — `FAUCET_GLOBAL_PER_DAY`
3. **the float floor** — `COURIER_MIN_FLOAT_XLM`, checked against the ledger on
   every request

The per-IP cap is deliberately 10 rather than 1 or 2. The faucet exists for a
QR code on a slide, and **a room full of people at a demo day shares one NAT
address** — a tight per-IP cap would serve two of them and turn the rest away.
The global cap and the float floor are what bound the burn; the per-IP one is
there to stop a scripted loop, not to ration a venue. Budget per recipient is
`FAUCET_AMOUNT_XLM` plus 1 XLM of locked reserve, so the default caps can cost
up to 800 XLM a day.

A cap that trips returns a sentence, not a stack trace, and the UI renders it
as written. A relayer that can no longer sponsor an account reserve is caught
the same way, before a link that could not be claimed gets created.

**Honest limitation:** layers 1 and 2 are a `Map` in module scope. On Vercel
that is per serverless instance and dies with it, so a caller spread across
cold starts gets more than the cap. It is a speed bump. Layer 3 is the real
gate. For anything past a demo this wants Vercel KV or Upstash behind the same
`reserve()` signature in `src/server/ratelimit.ts` — which is why that file is
separate.

---

## Deploying to Vercel

Root Directory: **`app`**. Framework preset: Next.js. Nothing else is special.

### Environment variables to set in Vercel

Project → Settings → Environment Variables. **Not one of these may be renamed
to start with `NEXT_PUBLIC_`.** Next.js inlines every `NEXT_PUBLIC_*` value
into the JavaScript it ships to the browser; the two secrets below sign
transactions and hold the float, and in the browser they are simply gone.

| variable | required | what it is |
| --- | --- | --- |
| `STELLAR_RELAYER_SECRET` | **yes — secret** | Signs every redemption, pays every fee, sponsors every recipient reserve. A hot wallet. |
| `STELLAR_SENDER_SECRET` | **yes — secret** | The account the money leaves, and where a reclaim returns it. |
| `STELLAR_HORIZON_URL` | no | Default `https://horizon-testnet.stellar.org` |
| `STELLAR_NETWORK_PASSPHRASE` | no | Default `Test SDF Network ; September 2015` |
| `STELLAR_FEE_PER_OP` | no | Max fee per operation in stroops. Default 1000. |
| `COURIER_MAX_SEND_XLM` | no | Largest single link `/api/claims` will create. Default 100. |
| `COURIER_MIN_FLOAT_XLM` | no | Stop creating claims below this spendable balance. Default 25. |
| `COURIER_SEND_PER_IP_PER_HOUR` | no | Default 10. |
| `FAUCET_AMOUNT_XLM` | no | Default 3. |
| `FAUCET_EXPIRES_HOURS` | no | Default 24. |
| `FAUCET_PER_IP_PER_DAY` | no | Default 10. |
| `FAUCET_GLOBAL_PER_DAY` | no | Default 200. |

The two marked **secret** are the entire secret surface of this app. Mark them
as sensitive in Vercel, and give them to Production and Preview separately if
you do not want preview deployments spending production float.

`.env` is git-ignored (`app/.gitignore`, with `!.env.example` so the template
is committed). Testnet keys only — `npm run setup:testnet` will not overwrite
an existing `.env`, so rotating keys is a deliberate act.

There is no database. The server stores nothing: no claim records, no
passphrases, no link keys. Everything it needs it reads back off the ledger.
That is why the sender's own copy of a link lives in their browser's
`localStorage`, and why clearing site data loses the link for good — the money
then comes back by reclaim and no other way.

---

## The three screens

### `/` — Send

Enter an amount, press **Get started**, get back a claim link **and a separate
passphrase**. Amounts are **XLM**, not dollars: the engine settles in native
XLM on testnet, and a screen that says `$25` while the ledger records 25 XLM is
a lie in the one place this product cannot afford one.

### `/claim/[id]` — Claim

The important screen. Who sent it, how much, one field, one button. No wallet,
seed phrase, trustline or address appears anywhere on the happy path. The
success state links to the transaction and to the account that did not exist a
moment earlier.

Handled states: waiting, already claimed, expired, returned to sender, link not
found, link with its fragment eaten in transit, wrong passphrase, rate limited,
float empty, and backend unreachable.

### `/try` — Faucet

Above.

---

## Exercising the states by hand

The mock's seeded demo links (`/claim/demo-waiting` and friends) are gone with
the mock. Real equivalents:

| state | how to reach it |
| --- | --- |
| waiting | send yourself a link from `/` |
| wrong passphrase | type anything else into a real link |
| already claimed | claim a link, then reload it |
| returned | `curl`-free: `npm run e2e` does it, or send with a 30-second window through `/api/claims` and reclaim after it |
| link not found | delete a character from the balance id |
| fragment lost | open a claim URL with everything from the `#` onwards removed |
| float empty | set `COURIER_MIN_FLOAT_XLM` above the current spendable balance and reload `/try` |

`POST /api/claims` accepts an `expiresInHours` as short as 15 seconds, on
purpose: the reclaim path is only testable end to end if a link can be made to
expire while someone is watching. The UI only offers 24 hours, 3 days and
7 days.

---

## Theme

**Monochrome: black, white and grey only.** Every colour is a custom property
on `:root` in `src/app/globals.css`, so colour can be reintroduced from one
block. The token *names* still describe their role:

```
--paper #F2F2F2   --card #FFFFFF   --ink #0F0F0F   --muted #6B6B6B
--line  #E2E2E2   --kraft #B9B9B9  --stamp #0F0F0F --delivered #0F0F0F
```

Dark mode is defined under `@media (prefers-color-scheme: dark)` guarded by
`:root:not([data-theme="light"])`, with a `:root[data-theme="dark"]` override
for the explicit toggle. Layout is mobile-first — most claims are opened on a
phone from a chat app.

---

## Known gaps

Honest list, so nothing reads as more finished than it is.

- Rate limiting is in-memory per instance. See the note above.
- One relayer account, so redemptions serialise on its sequence number.
  Concurrent claims under load will collide; the reference engine's note about
  a relayer pool or channel accounts applies here unchanged.
- No fee-stats percentile bidding and no fee-bump wrapper, so mainnet surge
  pricing would drop transactions. Testnet charges the minimum.
- `getClaimStatus` leans on Horizon history to tell `claimed` from `reclaimed`.
  On a pruned ingestion node a resolved claim degrades to `missing`.
- Sponsored reserves accumulate on the relayer: 1 XLM per recipient account,
  released only when the recipient merges the account or the relayer revokes
  the sponsorship. Nothing revokes them yet.
- The recipient lands with the claimed XLM and a sponsored account, which is
  spendable — but they hold no key material anywhere except the link and the
  passphrase they typed. There is no wallet screen yet, so "pass it on" is a
  claim about the ledger, not a feature of this app.
- `/api/claims/[id]/reclaim` is unauthenticated. It can only ever move money
  back to Courier's own sender account, so it is harmless with a single shared
  float, and would need auth the moment there is more than one sender.
- Mainnet would need the relayer key in an HSM/KMS signer rather than an
  environment variable.
