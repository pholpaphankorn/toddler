import test from "node:test";
import { summarize } from "../../../src/domain/outcome/index.ts";
import assert from "node:assert/strict";
import {
  fixture,
  issue,
  parked,
  usage,
  fillSlots,
} from "../../runner-fixture.ts";
import { fakeClock, recordFindings } from "../../fakes.ts";
import type { Config } from "../../../src/domain/config/index.ts";
import type { Seams } from "../../runner-fixture.ts";
import { StageFailure } from "../../../src/orchestration/stage/errors.ts";
import type { Job } from "../../../src/orchestration/runner/index.ts";

const block = (title = "Broken thing") =>
  `<sandcastle-findings>${JSON.stringify({
    findings: [
      {
        title,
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

const finderRunner = (overrides: Partial<Config> = {}, seams: Seams = {}) => {
  const made = fixture(
    { loops: ["implement-review", "testing"], ...overrides },
    seams,
  );
  const tracked: Promise<void>[] = [];
  const track = (promise: Promise<void>) => void tracked.push(promise);
  return { ...made, tracked, track, written: recordFindings(made.tracker) };
};

test("a finder stage runs on the landed base branch with the review role's models, and its findings pass the shape check", async () => {
  const { runner, fakeStage, tracked, track, written } = finderRunner();
  const seen: { job: Job; role: string; model?: string; finder?: boolean }[] =
    [];
  fakeStage.run = async (request) => {
    seen.push(request as never);
    return {
      log: "",
      sha: request.job.baseSha,
      stdout: block(),
      verification: "",
    };
  };
  await fillSlots(runner, "main", track);
  await Promise.all(tracked);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].finder, true);
  assert.equal(seen[0].job.baseSha, "base");
  assert.match(seen[0].job.branch, /^toddler\/finder-/);
  assert.equal(seen[0].role, "review");
  assert.equal(seen[0].model, runner.project.config.roles.review.models.codex);
  assert.deepEqual(
    written.map((f) => f.title),
    ["Broken thing"],
  );
  assert.equal(runner.activity.finding, false);
});

test("a malformed findings block is dropped by the shape check", async () => {
  const { runner, fakeStage, tracked, track, written } = finderRunner();
  fakeStage.run = async () => ({
    log: "",
    sha: "base",
    stdout: "<sandcastle-findings>{nope",
    verification: "",
  });
  await fillSlots(runner, "main", track);
  await Promise.all(tracked);
  assert.deepEqual(written, []);
  assert.equal(runner.store.state.droppedFindings, 1);
});

test("a finder stage starts only when no issue is ready and nothing waits to land", async () => {
  const { runner, fakeStage, tracker, tracked, track } = finderRunner();
  let finders = 0;
  fakeStage.impl = async () => ({
    sha: "reviewed",
    stdout: "Implementation done",
    verification: "",
  });
  const original = fakeStage.run.bind(fakeStage);
  fakeStage.run = async (request) => {
    if (!request.finder) return original(request);
    finders++;
    return { log: "", sha: "base", stdout: block(), verification: "" };
  };
  tracker.issues = async () => [issue(1)];
  await fillSlots(runner, "main", track);
  assert.equal(finders, 0, "an issue is ready");
  await Promise.all(tracked);

  tracker.issues = async () => [];
  const endLanding = runner.activity.beginLanding(9);
  await fillSlots(runner, "main", track);
  assert.equal(finders, 0, "a job is landing");
  endLanding();

  await fillSlots(runner, "main", track);
  await Promise.all(tracked);
  assert.equal(finders, 1);
});

test("a run without the testing loop starts no finder", async () => {
  const { runner, fakeStage, tracked, track } = {
    ...fixture(),
    tracked: [] as Promise<void>[],
    track: (_p: Promise<void>) => {},
  };
  let finders = 0;
  fakeStage.run = async () => {
    finders++;
    return { log: "", sha: "base", stdout: block(), verification: "" };
  };
  await fillSlots(runner, "main", track);
  await Promise.all(tracked);
  assert.equal(finders, 0);
});

test("a second finder stage waits while one is running", async () => {
  const { runner, fakeStage, tracked, track } = finderRunner();
  let finders = 0;
  const release = new AbortController();
  fakeStage.run = async () => {
    finders++;
    await parked(release.signal);
    return { log: "", sha: "base", stdout: block(), verification: "" };
  };
  await fillSlots(runner, "main", track);
  await fillSlots(runner, "main", track);
  await fillSlots(runner, "main", track);
  assert.equal(finders, 1);
  release.abort();
  await Promise.all(tracked);
  // One finder per run: an idle run with both loops on still ends.
  await fillSlots(runner, "main", track);
  await Promise.all(tracked);
  assert.equal(finders, 1);
});

test("a running finder holds a slot, so a ready issue waits for it", async () => {
  const { runner, fakeStage, tracker, tracked, track } = finderRunner();
  const release = new AbortController();
  let impls = 0;
  fakeStage.impl = async () => {
    impls++;
    return { sha: "x", stdout: "", verification: "" };
  };
  fakeStage.run = async () => {
    await parked(release.signal);
    return { log: "", sha: "base", stdout: block(), verification: "" };
  };
  await fillSlots(runner, "main", track);
  assert.ok(runner.activity.finding);
  tracker.issues = async () => [issue(1)];
  await fillSlots(runner, "main", track);
  assert.equal(impls, 0);
  release.abort();
  await Promise.all(tracked);
});

test("a finder does not start when its provider has no spare quota", async () => {
  const { runner, fakeStage, tracked, track } = finderRunner(
    {},
    {
      quotas: {
        reading: () => ({
          ...usage(50),
          fiveHour: { remainingPercent: 12 },
        }),
      },
    },
  );
  let finders = 0;
  fakeStage.run = async () => {
    finders++;
    return { log: "", sha: "base", stdout: block(), verification: "" };
  };
  await fillSlots(runner, "main", track);
  await Promise.all(tracked);
  assert.equal(finders, 0);
});

test("a finder stops at a deadline it cannot fit, whatever the stage timeout", async () => {
  const clock = fakeClock();
  const { runner, fakeStage, tracked, track } = finderRunner(
    { stageTimeoutMinutes: 30 },
    { clock, deadline: clock.now() + 60 * 60_000 },
  );
  let finders = 0;
  fakeStage.run = async () => {
    finders++;
    return { log: "", sha: "base", stdout: block(), verification: "" };
  };
  await fillSlots(runner, "main", track);
  await Promise.all(tracked);
  assert.equal(finders, 0);
});

test("a finder session that edits and commits leaves the base branch unchanged", async () => {
  const created: { branch: string; baseBranch: string }[] = [];
  const commands: string[] = [];
  const { runner, events, tracked, track, written } = finderRunner(
    {},
    {
      sandcastle: {
        codex: (model: string) => ({
          model,
          buildPrintCommand: () => ({ command: "cli", stdin: "" }),
        }),
        claudeCode: (model: string) => ({
          model,
          buildPrintCommand: () => ({ command: "cli", stdin: "" }),
        }),
        createSandbox: async (options: {
          branch: string;
          baseBranch: string;
        }) => {
          if (options.branch.startsWith("toddler/finder-"))
            created.push(options);
          return {
            worktreePath: `/fixture/${options.branch}`,
            close: async () => ({}),
            exec: async (command: string) => {
              commands.push(command);
              return {
                exitCode: command === "false" ? 1 : 0,
                stdout: "",
                stderr: "",
              };
            },
            // The agent edits a file and commits on whatever branch it is on.
            run: async () => {
              commands.push("git commit -am edit");
              return { stdout: block() };
            },
          };
        },
      },
    },
  );
  await fillSlots(runner, "main", track);
  await Promise.all(tracked);
  assert.equal(created.length, 1);
  assert.match(created[0].branch, /^toddler\/finder-/);
  assert.equal(created[0].baseBranch, "base");
  // The throwaway branch is deleted; the base branch is never moved, reset or deleted.
  assert.ok(
    events.some(
      (e) => e[1] === "branch" && e[2] === "-D" && e[3] === created[0].branch,
    ),
  );
  assert.ok(
    !events.some(
      (e) =>
        ["update-ref", "reset", "push", "merge"].includes(e[1]) ||
        (e[1] === "branch" && e.includes("main")),
    ),
  );
  assert.deepEqual(
    written.map((f) => f.title),
    ["Broken thing"],
  );
});

test("a run holding only the testing loop starts one finder and no issues", async () => {
  const { runner, fakeStage, tracker } = fixture({ loops: ["testing"] });
  const written = recordFindings(tracker);
  let finders = 0;
  let impls = 0;
  fakeStage.impl = async () => {
    impls++;
    return { sha: "x", stdout: "", verification: "" };
  };
  fakeStage.run = async () => {
    finders++;
    return { log: "", sha: "base", stdout: block(), verification: "" };
  };
  tracker.issues = async () => [issue(1)];
  await runner.run("main");
  assert.equal(finders, 1);
  assert.equal(impls, 0);
  assert.deepEqual(
    written.map((f) => f.title),
    ["Broken thing"],
  );
});

test("a testing session that keeps failing is tried once per trigger in a run, not back to back", async () => {
  const { runner, fakeStage, tracker } = fixture({ loops: ["testing"] });
  let finders = 0;
  fakeStage.run = async () => {
    finders++;
    throw new StageFailure("agent failed");
  };
  tracker.issues = async () => [];
  await runner.run("main");
  assert.equal(finders, 1);
});

const idleRun = (lastBaseline?: (now: number) => number) => {
  const { runner, fakeStage, clock, tracker } = fixture({
    loops: ["implement-review", "testing"],
  });
  const counted = { finders: 0 };
  fakeStage.run = async () => {
    counted.finders++;
    return { log: "", sha: "base", stdout: block(), verification: "" };
  };
  if (lastBaseline)
    runner.store.state.lastBaselineSession = new Date(
      lastBaseline(clock.now()),
    ).toISOString();
  tracker.issues = async () => [];
  return { runner, counted };
};

test("an idle run with both loops on runs one finder and ends", async () => {
  const { runner, counted } = idleRun();
  await runner.run("main");
  assert.equal(counted.finders, 1);
});

test("an idle run starts no testing session when the cadence is not due, and does not wait for it", async () => {
  const { runner, counted } = idleRun((now) => now);
  await runner.run("main");
  assert.equal(counted.finders, 0);
});

test("an idle run starts the testing session whose baseline is due", async () => {
  const { runner, counted } = idleRun((now) => now - 2 * 86_400_000);
  await runner.run("main");
  assert.equal(counted.finders, 1);
});

const waitingRun = (writes: boolean) => {
  const { runner, fakeStage, tracker, clock } = fixture({
    loops: ["implement-review", "testing"],
  });
  const built: number[] = [];
  let written = false;
  fakeStage.impl = async (job) => {
    built.push(job.number);
    return { sha: "x", stdout: "", verification: "" };
  };
  tracker.writeFinding = async () => {
    written = true;
    return { number: 1, landed: "applied" };
  };
  tracker.issues = async () => (written ? [issue(1)] : []);
  const original = fakeStage.run.bind(fakeStage);
  let finders = 0;
  fakeStage.run = async (request) => {
    if (!request.finder) return original(request);
    finders++;
    // The session takes six minutes before it answers.
    await clock.wait(6 * 60_000);
    return {
      log: "",
      sha: "base",
      stdout: writes
        ? block()
        : `<sandcastle-findings>{"findings":[]}</sandcastle-findings>`,
      verification: "",
    };
  };
  return { runner, built, finders: () => finders };
};

test("an idle run waits for a role session, builds the issue it writes and reports the wait", async () => {
  const { runner, built } = waitingRun(true);
  const outcome = await runner.run("main");
  assert.deepEqual([...new Set(built)], [1]);
  assert.equal(outcome.stop.kind, "no-available-issues");
  assert.ok(outcome.roleWait && outcome.roleWait.ms >= 6 * 60_000);
  assert.deepEqual(outcome.roleWait.wrote, { testing: 1 });
  assert.ok(
    summarize(outcome).lines.includes(
      `Waited for roles: ${Math.round(outcome.roleWait.ms / 60_000)} min; issues written: testing 1`,
    ),
  );
});

test("a role that writes nothing lets the run stop once with no available issues", async () => {
  const { runner, built, finders } = waitingRun(false);
  const outcome = await runner.run("main");
  assert.deepEqual(built, []);
  assert.equal(finders(), 1);
  assert.equal(outcome.stop.kind, "no-available-issues");
  assert.match(
    summarize(outcome).lines.join("\n"),
    /Waited for roles: \d+ min; issues written: none/,
  );
});

test("a run that did not wait prints no role wait line", async () => {
  const { runner, tracker } = fixture();
  tracker.issues = async () => [];
  const outcome = await runner.run("main");
  assert.equal(outcome.roleWait, undefined);
  assert.ok(!summarize(outcome).lines.some((l) => l.startsWith("Waited")));
});
