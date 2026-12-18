#!/usr/bin/env node
/**
 * npm run setup:x
 *
 * Generates the two secrets the X handle flow needs and prints them as env
 * lines to paste. It writes nothing: the same reason setup-mainnet.mjs does
 * not fund anything — a script that edits .env on its own is a script that
 * can overwrite a live secret, and COURIER_X_KEY_SECRET is live the moment
 * one claim is outstanding against it.
 *
 * It does not create the X app either, because only a person signed in to
 * developer.x.com can. What that part needs is printed below.
 */

import { randomBytes } from "node:crypto";

const origin = (process.argv[2] ?? "https://www.courier.cash").replace(/\/+$/, "");

const hex = () => randomBytes(32).toString("hex");

console.log(`
Courier — sending to an X handle
════════════════════════════════

1. Register the app
   developer.x.com → your project → User authentication settings

   Type of App        Web App / Automated App (a *confidential* client,
                      which is the one that gets a client secret)
   Callback URI       ${origin}/api/x/callback
   Website URL        ${origin}
   Scopes             users.read   tweet.read

   X returns a handle and a numeric id. It does not return an email address,
   and Courier does not ask for one.

2. Put the client id and secret in the environment

   X_CLIENT_ID=<from the app's Keys and tokens tab>
   X_CLIENT_SECRET=<from the same tab, shown once>

3. These two are yours to generate. Here they are:

   COURIER_X_KEY_SECRET=${hex()}
   COURIER_SESSION_SECRET=${hex()}

   COURIER_X_KEY_SECRET is the root of every handle's claim key. Guard it
   like STELLAR_RELAYER_SECRET: with it and a handle, anything addressed to
   that handle and not yet collected can be collected. Changing it strands
   every outstanding handle claim until the daily sweep returns it.

   COURIER_SESSION_SECRET signs the cookie that says a browser proved a
   handle. Rotating it signs everybody out and costs nothing else.

4. And the origin, so the callback URL above is the one Courier builds

   COURIER_ORIGIN=${origin}

Paste these into .env.local for development, or into the deployment's
environment variables in production. None of them may ever be given a
NEXT_PUBLIC_ prefix; all four are read on the server only.
`);
