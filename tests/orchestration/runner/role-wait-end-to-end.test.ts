import test from "node:test";
import assert from "node:assert/strict";
import { fixture, issue } from "../../runner-fixture.ts";
import { summarize } from "../../../src/domain/outcome/index.ts";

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
  const { runner, tracker, clock, fakeStage } = fixture({
    loops: ["implement-review", "testing"],
  });
  const start = clock.now();
  const ledger: { created: number; issues: number[] } = {
    created: 0,
    issues: [],
  };
  const built: { number: number; at: number }[] = [];
  fakeStage.impl = async (job) => {
    built.push({ number: job.number, at: clock.now() - start });
    return { sha: "x", stdout: "", verification: "" };
  };
  tracker.writeFinding = async () => {
    ledger.created++;
    ledger.issues = [1];
    return { number: 1, landed: "applied" };
  };
  tracker.issues = async () => ledger.issues.map((n) => issue(n));
  const original = fakeStage.run.bind(fakeStage);
  let finders = 0;
  fakeStage.run = async (request) => {
    if (!request.finder) return original(request);
    finders++;
    await clock.wait(FINDER_DELAY);
    return {
      log: "",
      sha: "base",
      stdout: writes
        ? found
        : `<sandcastle-findings>{"findings":[]}</sandcastle-findings>`,
      verification: "",
    };
  };
  return { runner, ledger, built, finders: () => finders, start, clock };
};

test("a run with an empty backlog stays online through a late finder, builds its issue and then stops", async () => {
  const { runner, ledger, built, start, clock } = project(true);
  const outcome = await runner.run("main");
  // Nothing was built before the finder wrote, so the run stayed online through its delay.
  assert.ok(built.length > 0);
  assert.ok(built.every((b) => b.number === 1 && b.at >= FINDER_DELAY));
  assert.equal(ledger.created, 1);
  assert.equal(outcome.stop.kind, "no-available-issues");
  assert.ok(clock.now() - start >= FINDER_DELAY);
  assert.ok(outcome.roleWait && outcome.roleWait.ms >= FINDER_DELAY);
  assert.deepEqual(outcome.roleWait.wrote, { testing: 1 });
  assert.match(
    summarize(outcome).lines.join("\n"),
    /Waited for roles: \d+ min; issues written: testing 1/,
  );
});

test("a finder that writes nothing stops the run once with no available issues", async () => {
  const { runner, ledger, built, finders } = project(false);
  const outcome = await runner.run("main");
  assert.deepEqual(built, []);
  assert.equal(ledger.created, 0);
  assert.equal(finders(), 1);
  assert.equal(outcome.stop.kind, "no-available-issues");
  assert.match(
    summarize(outcome).lines.join("\n"),
    /Waited for roles: \d+ min; issues written: none/,
  );
});
