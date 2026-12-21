import test from "node:test";
import assert from "node:assert/strict";
import { deliverRequest } from "../../../src/adapters/forge/request.ts";

test("held delivery disarms an open request before pushing its new head", async () => {
  const events: string[] = [];
  let armed = true;
  const result = await deliverRequest(
    {
      findRequest: async () => ({ url: "request", open: true }),
      openRequest: async () => {
        throw new Error("already open");
      },
      enableAutoMerge: async () => {
        armed = true;
      },
      disableAutoMerge: async () => {
        events.push("disable");
        armed = false;
      },
    },
    async () => {
      assert.equal(armed, false);
      events.push("push");
    },
    false,
    {
      branch: "branch",
      sha: "new",
      base: "main",
      issue: 1,
      title: "title",
      body: "body",
      hold: true,
    },
  );
  assert.deepEqual(events, ["disable", "push"]);
  assert.deepEqual(result, { state: "waiting", url: "request" });
});
