import test from "node:test";
import assert from "node:assert/strict";
import { fixture, issue, stub } from "../runner-fixture.ts";
import { summarize } from "../../src/outcome.ts";

const FINDER_DELAY = 6 * 60_000;
const found = `<sandcastle-findings>${JSON.stringify({
  findings: [
    {
      title: "Late thing",
      kind: "bug",
      severity: "low",
      fingerprint: { role: "testing", rule: "r", file: "a.ts", symbol: "f" },
      steps: ["run it"],
      expected: { path: "a.ts", quote: "ok" },
      actual: "not ok",
      environment: { commit: "c", node: "n", git: "g", macos: "m" },
      evidence: "output",
      acceptance: [
        "a test reproduces this and fails on the base branch, then passes",
      ],
      handsOn: false,
      adult: false,
      askBefore: "none",
      repro: "false",
    },
  ],
})}</sandcastle-findings>`;

// An empty backlog, a fake finder that answers after FINDER_DELAY fake minutes, and a fake agent that builds.
const project = (writes: boolean) => {
  const { runner } = fixture({ loops: ["implement-review", "testing"] });
  const start = runner.clock.now();
  const tracker: { created: number; issues: number[] } = {
    created: 0,
    issues: [],
  };
  const built: { number: number; at: number }[] = [];
  stub(runner).impl = async (job) => {
    built.push({ number: job.number, at: runner.clock.now() - start });
    return { sha: "x", stdout: "", verification: "" };
  };
  runner.tracker.createFinding = async () => {
    tracker.created++;
    tracker.issues = [1];
    return { number: 1 };
  };
  runner.tracker.issues = async () => tracker.issues.map((n) => issue(n));
  const original = stub(runner).run.bind(stub(runner));
  let finders = 0;
  stub(runner).run = async (request) => {
    if (!request.finder) return original(request);
    finders++;
    await runner.clock.wait(FINDER_DELAY);
    return {
      log: "",
      sha: "base",
      stdout: writes
        ? found
        : `<sandcastle-findings>{"findings":[]}</sandcastle-findings>`,
      verification: "",
    };
  };
  return { runner, tracker, built, finders: () => finders, start };
};

test("a run with an empty backlog stays online through a late finder, builds its issue and then stops", async () => {
  const { runner, tracker, built, start } = project(true);
  const outcome = await runner.run("main");
  // Nothing was built before the finder wrote, so the run stayed online through its delay.
  assert.ok(built.length > 0);
  assert.ok(built.every((b) => b.number === 1 && b.at >= FINDER_DELAY));
  assert.equal(tracker.created, 1);
  assert.equal(outcome.stop.kind, "no-available-issues");
  assert.ok(runner.clock.now() - start >= FINDER_DELAY);
  assert.ok(outcome.roleWait && outcome.roleWait.ms >= FINDER_DELAY);
  assert.deepEqual(outcome.roleWait.wrote, { testing: 1 });
  assert.match(
    summarize(outcome).lines.join("\n"),
    /Waited for roles: \d+ min; issues written: testing 1/,
  );
});

test("a finder that writes nothing stops the run once with no available issues", async () => {
  const { runner, tracker, built, finders } = project(false);
  const outcome = await runner.run("main");
  assert.deepEqual(built, []);
  assert.equal(tracker.created, 0);
  assert.equal(finders(), 1);
  assert.equal(outcome.stop.kind, "no-available-issues");
  assert.match(
    summarize(outcome).lines.join("\n"),
    /Waited for roles: \d+ min; issues written: none/,
  );
});
