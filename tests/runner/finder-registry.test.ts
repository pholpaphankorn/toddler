import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../runner-fixture.ts";

// The run's finder registry is data: a role added to it starts its session at idle, with no change to the run loop.
test("a made-up finder role starts its session at idle", async () => {
  const ran: string[] = [];
  const { runner } = fixture(
    { loops: ["made-up"] },
    {
      finderRoles: (host) => [
        {
          loop: "made-up",
          async startIfDue(baseBranch, baseSha, track) {
            return host.session(
              {
                role: "review",
                job: {
                  number: 0,
                  branch: "toddler/made-up-finder",
                  baseBranch,
                  baseSha,
                  status: "implementation",
                  reviewRounds: 0,
                  mergeFixRounds: 0,
                },
                async body() {
                  ran.push("body");
                },
                failed(error) {
                  throw error;
                },
              },
              track,
            );
          },
        },
      ],
    },
  );
  const tracked: Promise<void>[] = [];
  await runner.fillFinder("main", (p) => tracked.push(p));
  await Promise.all(tracked);
  assert.deepEqual(ran, ["body"]);
  assert.equal(runner.finders.busy, false);
});
