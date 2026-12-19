import assert from "node:assert/strict";
import { test } from "node:test";

const {
  Account,
  Asset,
  Claimant,
  Keypair,
  Memo,
  Networks,
  Operation,
  TransactionBuilder,
} = await import("@stellar/stellar-sdk");

// A relayer that exists only here. The module reads its key through config, so
// the environment has to be set before it is imported.
const relayerKey = Keypair.random();
process.env.STELLAR_NETWORK ??= "testnet";
process.env.STELLAR_RELAYER_SECRET = relayerKey.secret();
process.env.COURIER_MAX_SEND_XLM ??= "100";

const { inspectSend } = await import("./stellar.ts");

const RELAYER = relayerKey.publicKey();
const SENDER = Keypair.random().publicKey();
const RECIPIENT = Keypair.random().publicKey();

const DAY = 24 * 3600;

/**
 * The envelope `prepareSend` builds, and then whatever a caller might do to it
 * on the way back. Every test below is one such edit; the point of the file is
 * that each is refused.
 */
function build(
  edit: {
    ops?: "extra" | "missing" | "noSponsorship" | "sponsorOther" | "relayerSourced";
    claimants?: "two" | "senderNotSecond" | "relayerMissing" | "sweepTooEarly" | "recipientConditional";
    amount?: string;
    asset?: "usd";
    deadline?: number;
    memo?: string;
    timeout?: number;
    source?: string;
  } = {},
) {
  const now = Math.floor(Date.now() / 1000);
  const deadline = edit.deadline ?? now + 3600;
  const sweepAt = deadline + (edit.claimants === "sweepTooEarly" ? 60 : DAY);
  const sender = edit.source ?? SENDER;

  const recipient = new Claimant(
    RECIPIENT,
    edit.claimants === "recipientConditional"
      ? Claimant.predicateNot(Claimant.predicateBeforeAbsoluteTime(String(deadline)))
      : Claimant.predicateUnconditional(),
  );
  const back = new Claimant(
    edit.claimants === "senderNotSecond" ? Keypair.random().publicKey() : sender,
    Claimant.predicateNot(Claimant.predicateBeforeAbsoluteTime(String(deadline))),
  );
  const sweep = new Claimant(
    RELAYER,
    Claimant.predicateNot(Claimant.predicateBeforeAbsoluteTime(String(sweepAt))),
  );

  const claimants =
    edit.claimants === "two"
      ? [recipient, back]
      : edit.claimants === "relayerMissing"
        ? [recipient, back, new Claimant(Keypair.random().publicKey(), Claimant.predicateNot(Claimant.predicateBeforeAbsoluteTime(String(sweepAt))))]
        : [recipient, back, sweep];

  const builder = new TransactionBuilder(new Account(sender, "4"), {
    fee: "100",
    networkPassphrase: Networks.TESTNET,
  });

  if (edit.ops !== "noSponsorship") {
    builder.addOperation(
      Operation.beginSponsoringFutureReserves({
        sponsoredId: edit.ops === "sponsorOther" ? Keypair.random().publicKey() : sender,
        source: edit.ops === "relayerSourced" ? sender : RELAYER,
      }),
    );
  }

  builder.addOperation(
    Operation.createClaimableBalance({
      asset:
        edit.asset === "usd"
          ? new Asset("USD", Keypair.random().publicKey())
          : Asset.native(),
      amount: edit.amount ?? "5",
      claimants,
      source: sender,
    }),
  );

  if (edit.ops !== "missing") {
    builder.addOperation(Operation.endSponsoringFutureReserves({ source: sender }));
  }
  if (edit.ops === "extra") {
    builder.addOperation(
      Operation.payment({
        destination: RELAYER,
        asset: Asset.native(),
        amount: "1",
        source: sender,
      }),
    );
  }
  if (edit.memo) builder.addMemo(Memo.text(edit.memo));

  return builder.setTimeout(edit.timeout ?? 180).build();
}

function refused(tx: Parameters<typeof inspectSend>[0]): string {
  try {
    inspectSend(tx, RELAYER);
  } catch (err) {
    return (err as { detail?: string; message?: string }).detail ?? String(err);
  }
  throw new Error("that envelope was accepted and should not have been");
}

test("the prepared envelope is accepted and read back", () => {
  const shape = inspectSend(build(), RELAYER);
  assert.equal(shape.senderPublicKey, SENDER);
  assert.equal(shape.recipientPublicKey, RECIPIENT);
  assert.equal(shape.amount, "5");
  assert.equal(shape.memo, null);
  assert.ok(shape.deadline > Math.floor(Date.now() / 1000));
});

test("a handle label is read; anything else in the memo is refused", () => {
  assert.equal(inspectSend(build({ memo: "x|alice" }), RELAYER).memo, "x|alice");
  assert.match(refused(build({ memo: "pay me" })), /memo is not a handle label/);
});

test("a fourth operation rides on the same sponsorship, so it is refused", () => {
  assert.match(refused(build({ ops: "extra" })), /4 operations/);
});

test("the sponsorship sandwich has to be exactly that", () => {
  // Both of these come out as a count, which is the same refusal: the
  // sandwich has to open and close inside this transaction.
  assert.match(refused(build({ ops: "noSponsorship" })), /2 operations/);
  assert.match(refused(build({ ops: "missing" })), /2 operations/);
  assert.match(refused(build({ ops: "relayerSourced" })), /not sourced by the relayer/);
});

test("the relayer will not sponsor a stranger's reserves", () => {
  assert.match(
    refused(build({ ops: "sponsorOther" })),
    /sponsors somebody other than the sender/,
  );
});

test("the claimants are the whole promise, so each one is checked", () => {
  assert.match(refused(build({ claimants: "two" })), /2 claimants/);
  assert.match(refused(build({ claimants: "senderNotSecond" })), /second claimant/);
  assert.match(refused(build({ claimants: "relayerMissing" })), /third claimant/);
  assert.match(refused(build({ claimants: "sweepTooEarly" })), /grace period/);
  assert.match(
    refused(build({ claimants: "recipientConditional" })),
    /first claimant is conditional/,
  );
});

test("only XLM, only within the cap", () => {
  assert.match(refused(build({ asset: "usd" })), /not XLM/);
  assert.match(refused(build({ amount: "1000" })), /over the cap/);
});

test("a deadline in the past, or a month out, is not one we built", () => {
  const now = Math.floor(Date.now() / 1000);
  assert.match(refused(build({ deadline: now - 60 })), /already passed/);
  assert.match(refused(build({ deadline: now + 40 * DAY })), /more than a month/);
});

test("our signature does not outlive the attempt", () => {
  assert.match(refused(build({ timeout: 7200 })), /time bounds too far out/);
});

test("the relayer will not source the envelope", () => {
  assert.match(refused(build({ source: RELAYER })), /sourced by the relayer/);
});
