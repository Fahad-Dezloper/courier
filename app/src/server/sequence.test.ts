/**
 * Unit tests for the per-account submission queue.
 *
 *   npm test
 *
 * Concurrency code that is only exercised by a burst of real traffic is
 * concurrency code nobody checks, so the ordering guarantees are pinned here
 * with promises instead of with Horizon. The two properties that matter:
 *
 *   - two callers for the same account never hold a turn at the same time
 *   - a caller that gives up does not wedge the queue behind it
 *
 * The second is the one that would be invisible until a demo: a lease that is
 * dropped without being released leaves every later request for that account
 * hanging until the function times out.
 */

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { acquire, queueDepth, resetQueues } from "./sequence.ts";

const tick = (ms = 0) => new Promise((done) => setTimeout(done, ms));

beforeEach(() => {
  resetQueues();
});

test("an uncontended turn is granted immediately and is not marked contended", async () => {
  const lease = await acquire("sender", 1000);
  assert.ok(lease);
  assert.equal(lease.contended, false);
  lease.release();
});

test("two callers for one account are serialised, in arrival order", async () => {
  const order: string[] = [];

  const first = (async () => {
    const lease = await acquire("sender", 1000);
    assert.ok(lease);
    order.push("first in");
    await tick(40);
    order.push("first out");
    lease.release();
  })();

  await tick(5); // make the arrival order deterministic

  const second = (async () => {
    const lease = await acquire("sender", 1000);
    assert.ok(lease);
    order.push("second in");
    assert.equal(lease.contended, true, "the second caller waited");
    order.push("second out");
    lease.release();
  })();

  await Promise.all([first, second]);

  assert.deepEqual(order, ["first in", "first out", "second in", "second out"]);
});

test("different accounts do not wait for each other", async () => {
  const sender = await acquire("sender", 1000);
  assert.ok(sender);

  const relayer = await acquire("relayer", 1000);
  assert.ok(relayer);
  assert.equal(relayer.contended, false);

  sender.release();
  relayer.release();
});

test("a caller whose turn never comes is refused rather than queued forever", async () => {
  const holder = await acquire("sender", 1000);
  assert.ok(holder);

  const refused = await acquire("sender", 30);
  assert.equal(refused, null);

  holder.release();
});

test("a refused caller does not wedge the ones behind it", async () => {
  // The failure this is here for: a lease that leaves the queue without
  // resolving its own link in the chain blocks every later request.
  const holder = await acquire("sender", 1000);
  assert.ok(holder);

  const refused = await acquire("sender", 20);
  assert.equal(refused, null);

  holder.release();

  const after = await acquire("sender", 1000);
  assert.ok(after, "the queue still moves after a refusal");
  after.release();
});

test("the queue drains in order through several waiters", async () => {
  const served: number[] = [];
  const runs: Promise<void>[] = [];

  for (let i = 0; i < 5; i += 1) {
    runs.push(
      (async () => {
        const lease = await acquire("sender", 2000);
        assert.ok(lease, `caller ${i} got a turn`);
        served.push(i);
        await tick(5);
        lease.release();
      })(),
    );
    await tick(2);
  }

  await Promise.all(runs);
  assert.deepEqual(served, [0, 1, 2, 3, 4]);
});

test("releasing twice is harmless", async () => {
  const lease = await acquire("sender", 1000);
  assert.ok(lease);
  lease.release();
  lease.release();

  const next = await acquire("sender", 1000);
  assert.ok(next);
  assert.equal(next.contended, false);
  next.release();
});

test("the queue empties back to zero", async () => {
  assert.equal(queueDepth("sender"), 0);

  const lease = await acquire("sender", 1000);
  assert.ok(lease);
  assert.equal(queueDepth("sender"), 1);

  lease.release();
  assert.equal(queueDepth("sender"), 0);
});

test("depth counts the waiters, and refusals come back off it", async () => {
  const holder = await acquire("sender", 1000);
  assert.ok(holder);

  const pending = acquire("sender", 1000);
  await tick(5);
  assert.equal(queueDepth("sender"), 2, "holder plus one waiter");

  assert.equal(await acquire("sender", 20), null);
  assert.equal(queueDepth("sender"), 2, "the refusal left again");

  holder.release();
  const second = await pending;
  assert.ok(second);
  second.release();
  assert.equal(queueDepth("sender"), 0);
});
