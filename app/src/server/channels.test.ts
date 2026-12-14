/**
 * Unit tests for the channel pool.
 *
 *   npm test
 *
 * No network: `takeChannel` decides *which* account sources an envelope and
 * holds the turn for it, and that decision is pure. The part that talks to
 * Horizon is `send()` in stellar.ts, which is covered by `npm run e2e`.
 *
 * The behaviours pinned here are the ones a burst depends on. A pool that
 * always hands out channel 0 is a pool of one, and a pool that waits on a busy
 * channel before noticing a free one is no faster than having none.
 *
 * This file imports `./channels.ts` by its real filename, as its own imports
 * do, because Node's resolver needs the extension and this module is worth
 * being able to run outside Next.
 */

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { Keypair } from "@stellar/stellar-sdk";

import {
  channelCount,
  channelPublicKeys,
  resetChannelCache,
  takeChannel,
  type ChannelResult,
} from "./channels.ts";
import { queueDepth, resetQueues } from "./sequence.ts";

/** A pool of n throwaway keys, configured the way a deployment would. */
function configure(n: number): string[] {
  const keys = Array.from({ length: n }, () => Keypair.random());
  process.env.STELLAR_CHANNEL_SECRETS = keys.map((k) => k.secret()).join(",");
  resetChannelCache();
  return keys.map((k) => k.publicKey());
}

function held(result: ChannelResult): string {
  assert.equal(result.kind, "turn");
  if (result.kind !== "turn") throw new Error("unreachable");
  return result.turn.keypair.publicKey();
}

beforeEach(() => {
  resetQueues();
  resetChannelCache();
  delete process.env.STELLAR_CHANNEL_SECRETS;
});

test("no channels configured is a supported state, not an error", async () => {
  const result = await takeChannel(1000);
  assert.equal(result.kind, "unconfigured");
  assert.equal(channelCount(), 0);
  assert.deepEqual(channelPublicKeys(), []);
});

test("an empty or whitespace-only setting is the same as none", async () => {
  process.env.STELLAR_CHANNEL_SECRETS = "  ,  , ";
  resetChannelCache();
  assert.equal(channelCount(), 0);
  assert.equal((await takeChannel(1000)).kind, "unconfigured");
});

test("the configured secrets are parsed into the pool", () => {
  const keys = configure(3);
  assert.equal(channelCount(), 3);
  assert.deepEqual(channelPublicKeys(), keys);
});

test("consecutive turns rotate rather than reusing channel 0", async () => {
  configure(4);
  const picked: string[] = [];
  for (let i = 0; i < 4; i += 1) {
    const turn = await takeChannel(1000);
    picked.push(held(turn));
    if (turn.kind === "turn") turn.turn.lease.release();
  }
  // Released immediately, so every channel is free every time: only the cursor
  // stops this being the same account four times over.
  assert.equal(new Set(picked).size, 4, `rotated across the pool: ${picked.join(" ")}`);
});

test("a burst is spread one per channel, with nobody waiting", async () => {
  const keys = configure(8);
  const turns = await Promise.all(Array.from({ length: 8 }, () => takeChannel(1000)));

  const used = turns.map(held);
  assert.equal(new Set(used).size, 8, "eight concurrent sends took eight channels");
  assert.deepEqual([...used].sort(), [...keys].sort());

  for (const t of turns) {
    assert.equal(t.kind, "turn");
    if (t.kind === "turn") {
      assert.equal(t.turn.lease.contended, false, "nobody queued");
      t.turn.lease.release();
    }
  }
});

test("a free channel is found without waiting on a busy one", async () => {
  configure(3);

  // Hold the one the cursor is about to offer.
  const first = await takeChannel(1000);
  const firstKey = held(first);

  // This must not block behind it. A 0ms budget would be refused if it queued.
  const second = await takeChannel(0);
  assert.equal(second.kind, "turn");
  assert.notEqual(held(second), firstKey);

  if (first.kind === "turn") first.turn.lease.release();
  if (second.kind === "turn") second.turn.lease.release();
});

test("when every channel is busy the caller queues rather than doubling up", async () => {
  configure(2);

  const a = await takeChannel(1000);
  const b = await takeChannel(1000);
  assert.notEqual(held(a), held(b));

  const queued = takeChannel(2000);
  await new Promise((done) => setTimeout(done, 10));

  const depths = channelPublicKeys().map((k) => queueDepth(k));
  assert.deepEqual(depths.toSorted(), [1, 2], "one holder each, one waiter on one of them");

  if (a.kind === "turn") a.turn.lease.release();
  if (b.kind === "turn") b.turn.lease.release();

  const third = await queued;
  assert.equal(third.kind, "turn");
  if (third.kind === "turn") {
    assert.equal(third.turn.lease.contended, true, "it waited for a turn");
    third.turn.lease.release();
  }
});

test("a full pool with no budget is reported busy, with the numbers", async () => {
  configure(2);
  const a = await takeChannel(1000);
  const b = await takeChannel(1000);

  const refused = await takeChannel(20);
  assert.equal(refused.kind, "busy");
  if (refused.kind === "busy") {
    assert.equal(refused.channels, 2);
    assert.ok(refused.deepest >= 1);
  }

  if (a.kind === "turn") a.turn.lease.release();
  if (b.kind === "turn") b.turn.lease.release();

  // And a refusal must not have wedged the pool.
  const after = await takeChannel(1000);
  assert.equal(after.kind, "turn");
  if (after.kind === "turn") after.turn.lease.release();
});

test("the pool drains back to empty", async () => {
  configure(3);
  const turns = await Promise.all([takeChannel(1000), takeChannel(1000), takeChannel(1000)]);
  for (const t of turns) if (t.kind === "turn") t.turn.lease.release();
  for (const key of channelPublicKeys()) assert.equal(queueDepth(key), 0);
});

test("reconfiguring replaces the pool", () => {
  const first = configure(2);
  assert.deepEqual(channelPublicKeys(), first);
  const second = configure(5);
  assert.equal(channelCount(), 5);
  assert.deepEqual(channelPublicKeys(), second);
  assert.notDeepEqual(channelPublicKeys(), first);
});
