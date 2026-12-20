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
| `npm run e2e:x`        | the same proof for the X handle path                       |
| `npm run setup:x`      | what to register at X, and the two secrets the flow needs  |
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
truncated link, the claim itself, claiming twice,
tripping, and reclaim before and after the deadline.

---

## How it is put together

```
src/app/page.tsx            Send screen
src/app/claim/[id]/page.tsx Claim screen

src/lib/courier.ts          The ONLY module the screens import. A browser
                            client for the routes below. Knows no Stellar.
src/lib/codes.ts            The error vocabulary, shared with the server.

src/app/api/claims/              POST   create a claim, by link or by X handle
src/app/api/claims/[id]/         GET    status, read off the ledger
src/app/api/claims/[id]/claim/   POST   redeem with the link half + passphrase
src/app/api/claims/[id]/claim-x/ POST   redeem as the X handle this browser proved
src/app/api/claims/[id]/reclaim/ POST   sender takes it back
src/app/api/x/login|callback/    GET    sign in with X (OAuth 2.0 + PKCE)
src/app/api/x/me/                GET    who this browser is on X; POST signs out
src/app/api/x/inbox/             GET    what is waiting for that handle

src/server/stellar.ts       The transaction engine
src/server/derive.ts        The split key: link half + passphrase half -> keypair
src/server/xhandle.ts       Handle -> memo, and handle -> the key that can claim
src/server/xauth.ts         The X handshake and the signed session cookie
src/server/wordlist.ts      512 words, so six words are 54 bits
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
- **spoken half** — six words from a 512-word list, 54 bits, delivered in a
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

## What bounds the money

`/api/claims` is unauthenticated, and what it can cost changed shape when the
money moved into the sender's own wallet. It no longer spends a float: the
amount leaves the sender's account, signed in their wallet, and this server has
no key that can spend it. What it still commits is the relayer's working
capital — three base reserves sponsored per outstanding claim, plus a fee and
the recipient's account reserve when one is collected — so two caps stand
between that and a for-loop.

**1. Per address, in memory.** `COURIER_SEND_PER_IP_PER_HOUR`, counted per
IPv6 /64 rather than per address, because one home connection is handed 18
quintillion of those and a per-address cap is free to walk past. It still lives
in a `Map` in one serverless instance's memory, so it dies on a cold start and
multiplies by however many instances the traffic provokes. A speed bump.

**2. The float floor.** `COURIER_MIN_FLOAT_XLM`, checked against the relayer's
live spendable balance before it agrees to sponsor anything, so it always keeps
enough to redeem and return what is already outstanding.

There used to be a third — a daily budget in XLM, measured off the sender
account's own ledger history. It is gone, and putting it back would be a cap on
how much of their own money a stranger may send rather than a protection of
anything. For anything past a launch balance, cap 1 wants Vercel KV or Upstash
behind the same `reserve()` signature in `src/server/ratelimit.ts`, which is
why that file is separate.

### The one place a signature is given to a stranger's transaction

`/api/claims/submit` takes an envelope from a browser and puts the relayer's
signature on it. That signature commits a reserve, so the envelope is read
operation by operation first: exactly three operations in one order, the
sponsorship sourced by the relayer and aimed at the transaction's own source,
native XLM within the cap, three claimants with the deadlines the server
chose, a memo that is absent or a handle label, and time bounds that do not
outlive the attempt. `inspectSend` in `src/server/stellar.ts` is that reader,
and `stellar.inspect.test.ts` builds a transaction for every refusal in it.

### What a send actually costs

Worth knowing before pricing anything, and none of it falls on the sender:
they are debited the amount they typed and about 0.00003 XLM of fee, nothing
else.

What the relayer carries, per claim: **1.5 XLM** of reserve while it is
outstanding, three base reserves for a balance with three claimants, returned
when it resolves either way. But a *successful* claim opens a brand-new account
for the recipient, sponsored by the relayer, and that sponsorship is permanent:
the recipient would have to merge the account to release it, and nothing in the
product asks them to. So every delivered payment costs the relayer roughly
1 XLM that does not come back.

At a 1% fee, a 5 XLM send earns 0.05 XLM against 1 XLM of sunk reserve, and a
5,000 XLM send earns 50. The unit economics only work at larger amounts, or if
recipients eventually sweep and close their accounts. This is a product
question, not a bug, but any percentage fee on a small send has to account for
it.

---

## Deploying to Vercel

Root Directory: **`app`**. Framework preset: Next.js.

**Node must be 22.12 or later.** `@stellar/stellar-sdk` 17 requires it, and a
build on Vercel's older default fails on install rather than at runtime, which
is at least honest about it. `package.json` now declares `engines`, so the
platform picks the right one; set it in Project Settings too if you want to be
certain.

`vercel.json` registers one cron on `/api/cron/sweep`, which reclaims every
expired claim. It is not optional on mainnet. See [the sweep](#the-sweep).

It runs **once a day**, because that is the fastest a Hobby plan allows: an
hourly schedule is rejected at deploy time, not at run time, so the build fails
outright. A daily sweep means an expired claim comes home within a day of its
deadline rather than within an hour. On a Pro plan change the schedule to
`17 * * * *` and it will be the hour.

### Environment variables to set in Vercel

Project → Settings → Environment Variables. **Not one of these may be renamed
to start with `NEXT_PUBLIC_`.** Next.js inlines every `NEXT_PUBLIC_*` value
into the JavaScript it ships to the browser; the secrets below sign
transactions and sponsor reserves, and in the browser they are simply gone.

| variable | required | what it is |
| --- | --- | --- |
| `STELLAR_NETWORK` | no, but set it | `public` or `testnet`. Defaults to `public`. The passphrase and the default Horizon are both derived from it, so the two cannot disagree. |
| `STELLAR_RELAYER_SECRET` | **yes — secret** | Signs every redemption, pays every fee, sponsors every recipient reserve. A hot wallet. |
| `CRON_SECRET` | **on mainnet — secret** | Authorises the hourly sweep. Empty refuses every call rather than allowing every call. `openssl rand -hex 32`. |
| `STELLAR_CHANNEL_SECRETS` | no — secret | Comma-separated fee-paying channel keys. Empty is supported; with them a burst fits in one ledger instead of one per ledger. |
| `STELLAR_HORIZON_URL` | no | Defaults to SDF's instance for the chosen network. Worth overriding: SDF keeps one year of history and its rate limit is unpublished. |
| `COURIER_MAX_SEND_XLM` | no | Largest single claim, default and ceiling 100,000. It can only lower the cap: `SEND_CEILING_XLM` in `config.ts` is compiled in. **Read the note there before raising the ceiling** — this number and the passphrase width move together. |
| `COURIER_MIN_FLOAT_XLM` | no | Stop opening claims when the relayer's spendable balance falls below this. Default 25. |
| `COURIER_SEND_PER_IP_PER_HOUR` | no | Default 10. Per /64, and a speed bump rather than a gate. |
| `STELLAR_FEE_PER_OP` | no | Max fee per operation in stroops. Default 1000. |
| `STELLAR_FEE_CAP_PER_OP` | no | Ceiling the engine escalates to under surge. Default 20000. |
| `STELLAR_HORIZON_TIMEOUT_MS` | no | Default 20000. The SDK's own default is wait-forever. |
| `STELLAR_SUBMIT_ATTEMPTS` | no | Default 3. |
| `STELLAR_SEQUENCE_WAIT_MS` | no | How long a send queues for a turn before answering busy. Default 30000. |
| `X_CLIENT_ID` | for the X flow | From the app registered at developer.x.com, as a confidential OAuth 2.0 client. Empty switches the handle tab off. |
| `X_CLIENT_SECRET` | for the X flow — **secret** | Its secret. |
| `COURIER_ORIGIN` | for the X flow | Where Courier is reached, e.g. `https://www.courier.cash`. Builds the OAuth callback URL and decides whether the session cookie is `Secure`. Never derived from the Host header. |
| `COURIER_X_KEY_SECRET` | for the X flow — **secret** | The root of every handle key: `seed = HKDF(this, "x:<handle>")`. As sensitive as the relayer secret, and changing it strands outstanding handle claims until the sweep. `openssl rand -hex 32`. |
| `COURIER_SESSION_SECRET` | for the X flow — **secret** | Signs the cookie that says a browser proved a handle. Empty makes the server refuse sessions rather than accept forged ones. `openssl rand -hex 32`. |
| `COURIER_SESSION_TTL_MS` | no | How long a proved handle is remembered. Default 900000 (15 minutes). |
| `COURIER_CLAIM_PER_X_USER_PER_HOUR` | no | Collections per X account per hour. Default 20. |
| `COURIER_MIN_HANDLE_SEND_XLM` | no | Floor on a handle send, because collecting opens an account. Default 1.5. |

Everything marked **secret** is the secret surface of this app. Mark each one
sensitive in Vercel, and give Production and Preview separate values, or a
preview deployment spends production float.

`.env` is git-ignored (`app/.gitignore`, with `!.env.example` so the template
is committed). `npm run setup:testnet` will not overwrite an existing `.env`,
so rotating keys is a deliberate act. For mainnet, `npm run setup:mainnet --
--yes` mints keys into `.env.mainnet` and prints only the public ones. It
deliberately cannot fund anything: there is no friendbot on mainnet, and
sending real money should be a transaction you sign yourself.

### The sweep

`/api/cron/sweep` reclaims every claim whose deadline has passed. It reads the
sender's own claimable balances, takes only those with a parsable expiry that
is already in the past, and reclaims them one at a time.

It is not housekeeping. "Unclaimed money returns itself" was true only in the
sense that the sender *could* take it back; nothing ever did. The recipient's
claimant is unconditional, so it never expires, and the deadline only makes the
sender's claimant satisfiable. A link that leaked stayed spendable for as long
as nobody noticed, which is what made the four-word passphrase a worse bet than
it reads. The sweep is what turns the deadline into a deadline.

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

A second tab addresses the money to an **X handle** instead. No passphrase is
produced on that path and no link half exists: the claim is addressed to a key
derived from the handle, and the screen that follows offers X's own composer
with the message already in it. The tab says so and stops sending where the
deployment has no X app configured.

### `/x` — The handle's inbox

Sign in with X and everything addressed to that handle is listed, read straight
off the ledger. It is the one page nobody can be sent a link to: somebody said
"I sent it on X", and this is where it is.

### `/claim/[id]` — Claim

The important screen. Who sent it, how much, one field, one button. No wallet,
seed phrase, trustline or address appears anywhere on the happy path. The
success state links to the transaction and to the account that did not exist a
moment earlier.

Handled states: waiting, already claimed, expired, returned to sender, link not
found, link with its fragment eaten in transit, wrong passphrase, rate limited,
float empty, and backend unreachable.

A claim addressed to a handle shows the same amount and sender, and instead of
the passphrase field one button: sign in with X, then collect. Its own states:
not signed in, signed in as somebody else, sign-in expired mid-page, sign-in
cancelled at X, and X not configured here. It has no fragment to lose, so the
"link not found" shortcut is made after the server answers rather than before —
making it first told every handle recipient their money did not exist.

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
| float empty | set `COURIER_MIN_FLOAT_XLM` above the current spendable balance and send from `/` |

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
