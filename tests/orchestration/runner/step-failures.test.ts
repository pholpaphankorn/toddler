// What a run does when one of its steps fails, as the table in docs/adr/0002-runner-is-a-flow.md says: which failures
// end the run, which only back off and which are logged while the run goes on.
import test from "node:test";
import assert from "node:assert/strict";
import { captureConsole } from "../../capture-console.ts";
import { fixture, issue } from "../../runner-fixture.ts";
import type { Run } from "../../../src/orchestration/runner/index.ts";

// Runs to the end and answers how it stopped, the host error's message if there is one, and what was logged.
async function ended(runner: Pick<Run, "run">) {
  const said = captureConsole();
  const failed = captureConsole("error");
  try {
    const { stop } = await runner.run("main");
    return {
      kind: stop.kind,
      error: stop.kind === "host-error" ? stop.error.message : undefined,
      log: [...said.lines, ...failed.lines].join("\n"),
    };
  } finally {
    said.restore();
    failed.restore();
  }
}

test("free space that cannot be read ends the run and starts nothing", async () => {
  const { runner, tracker, events } = fixture(
    {},
    {
      freeSpace: async () => {
        throw new Error("statfs failed");
      },
    },
  );
  tracker.issues = async () => [issue(1)];
  const run = await ended(runner);
  assert.equal(run.kind, "host-error");
  assert.match(run.error!, /statfs failed/);
  assert.ok(!events.some(([what]) => what === "stage"));
});

test("a base commit that git cannot resolve ends the run", async () => {
  const { runner, tracker, events } = fixture(
    {},
    {
      git:
        (next) =>
        async (file, args = [], options) => {
          if (args[0] === "rev-parse") throw new Error("fatal: bad revision");
          return next(file, args, options);
        },
    },
  );
  tracker.issues = async () => [issue(1)];
  const run = await ended(runner);
  assert.equal(run.kind, "host-error");
  assert.match(run.error!, /bad revision/);
  assert.ok(!events.some(([what]) => what === "stage"));
});

test("a tracker that cannot load the base ends the run", async () => {
  const { runner, tracker, events } = fixture();
  tracker.issues = async () => [issue(1)];
  tracker.readFrom = async () => {
    throw new Error("cannot read the issues folder");
  };
  const run = await ended(runner);
  assert.equal(run.kind, "host-error");
  assert.match(run.error!, /cannot read the issues folder/);
  assert.ok(!events.some(([what]) => what === "stage"));
});

test("a finder's failed issue read backs off, then the session starts", async () => {
  const { runner, tracker, clock, fakeStage } = fixture({ loops: ["testing"] });
  const from = clock.now();
  let sessions = 0;
  tracker.issues = async () => {
    if (clock.now() - from < 30_000) throw new Error("gh: HTTP 502");
    return [];
  };
  fakeStage.run = async ({ job }) => {
    sessions++;
    return {
      log: "",
      sha: job.baseSha,
      stdout: '<sandcastle-findings>{"findings":[]}</sandcastle-findings>',
      verification: "",
    };
  };
  const run = await ended(runner);
  assert.match(run.log, /fill testing failed .*trying again in 1 min/);
  assert.equal(sessions, 1);
  assert.notEqual(run.kind, "host-error");
});

test("a failed look for open requests at startup is logged and the run goes on", async () => {
  const { runner, tracker, forge, state } = fixture({ landing: "request" });
  tracker.issues = async () => [issue(1)];
  forge.openRequests = async () => {
    throw new Error("gh: HTTP 502");
  };
  const run = await ended(runner);
  assert.match(run.log, /\[resume\] gh: HTTP 502/);
  assert.equal(state.jobs[1].status, "landed");
});

test("a failed branch listing in the sweep is logged and the run goes on", async () => {
  const { runner, tracker, state } = fixture(
    { landing: "request" },
    {
      git:
        (next) =>
        async (file, args = [], options) => {
          if (args[0] === "for-each-ref") throw new Error("broken refs");
          return next(file, args, options);
        },
    },
  );
  tracker.issues = async () => [issue(1)];
  const run = await ended(runner);
  assert.match(run.log, /\[cleanup\] could not list branches: broken refs/);
  assert.equal(state.jobs[1].status, "landed");
});

test("a failed last read of the base is logged and does not change how the run ended", async () => {
  const { runner, tracker } = fixture();
  let reads = 0;
  tracker.readFrom = async () => {
    if (++reads > 1) throw new Error("base gone");
  };
  const run = await ended(runner);
  assert.equal(reads, 2);
  assert.match(run.log, /\[cleanup\] could not read the base again: base gone/);
  assert.notEqual(run.kind, "host-error");
});
