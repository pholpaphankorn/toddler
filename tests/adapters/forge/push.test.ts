import test from "node:test";
import assert from "node:assert/strict";
import { deliverPush } from "../../../src/adapters/forge/push.ts";

const input = {
  branch: "b",
  sha: "a".repeat(40),
  base: "main",
  issue: 1,
  title: "t",
  body: "",
};
const failing = (message: string) => async () => {
  throw new Error(message);
};
const mismatch = (ref: string) =>
  ` ! [remote rejected] x -> main (failed to update ref)\nerror: cannot lock ref '${ref}': is at ${"b".repeat(40)} but expected ${"c".repeat(40)}`;

test("deliverPush: an old-SHA mismatch on the target ref is a moved base", async () => {
  const delivered = await deliverPush(
    failing(mismatch("refs/heads/main")),
    input,
  );
  assert.equal(delivered.state, "moved");
});

test("deliverPush: a policy refusal or another ref's mismatch stays refused", async () => {
  for (const message of [
    " ! [remote rejected] x -> main (protected branch hook declined)",
    mismatch("refs/heads/other"),
  ])
    assert.equal((await deliverPush(failing(message), input)).state, "refused");
});
