import { issueOneBranch } from "../orchestration/landing/fixture.ts";
import { savedPrompt } from "../../src/infrastructure/utils/index.ts";
import { fakeTracker } from "../fakes.ts";
import {
  turn,
  until,
  fixture,
  fake,
  config,
  usage,
  issue,
  report,
  alternating,
  parked,
  isolatedIssues,
} from "../runner-fixture.ts";

import { FilesTracker } from "../../src/adapters/tracker/index.ts";

import { AttentionError } from "../../src/domain/jobs/index.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { reviewReport } from "../../src/domain/review/verdict.ts";
import { Quotas } from "../../src/domain/quota/index.ts";

import { type Job } from "../../src/orchestration/runner/index.ts";

import { StageFailure } from "../../src/orchestration/stage/errors.ts";

import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from "node:fs";
import "../../src/adapters/providers/index.ts";

import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  providers,
  type Provider,
  modelList,
} from "../../src/domain/config/index.ts";

import { withConsole } from "../capture-console.ts";

test("current state round-trips on load", async () => {
  const { loadState } = await import("../../src/orchestration/runner/index.ts");
  const current = fileURLToPath(
    new URL("../fixtures/state/current.json", import.meta.url),
  );
  assert.deepEqual(
    loadState(current, "repo"),
    JSON.parse(readFileSync(current, "utf8")),
  );
});

test("failed stages appear in the summary and survive a run without retry", async () => {
  const { runner, state, tracker, fakeStage } = fixture();
  tracker.issues = async () => [issue(1)];
  fakeStage.impl = async () => {
    throw new StageFailure("stage broke", "stage.log");
  };
  const outcome = await runner.run("main");
  assert.equal(state.jobs[1].attention?.reason, "stage-failed");
  assert.equal(state.jobs[1].attention?.log, "stage.log");
  assert.deepEqual(outcome.attention, [
    {
      number: 1,
      reason: "stage-failed",
      detail: "stage broke",
      log: "stage.log",
    },
  ]);
  tracker.issues = async () => [];
  await runner.run("main");
  assert.equal(state.jobs[1].attention?.detail, "stage broke");
});

// Only the tests that count progress lines need the console.
async function captureLog<T>(run: () => Promise<T>) {
  const { result, lines } = await withConsole("log", run);
  return { outcome: result, lines };
}

test("a run with only waiting-on-you jobs exits 0", async () => {
  for (const forge of ["github", "none"] as const) {
    const { runner, state, tracker } = fixture({ forge });
    tracker.issues = async () => [issue(1)];
    const outcome = await runner.run("main");
    assert.equal(state.jobs[1].status, "approved");
    assert.equal(state.jobs[1].attention, undefined);
    assert.deepEqual(outcome.attention, []);
    assert.deepEqual(outcome.stop, { kind: "no-available-issues" });
    assert.deepEqual(outcome.landed, []);
    assert.deepEqual(outcome.waiting, [
      {
        number: 1,
        ref:
          forge === "none"
            ? "toddler/issue-1"
            : "https://github.com/example/repo/pull/1",
      },
    ]);
    assert.deepEqual(outcome.attention, []);
  }
});

test("a freed slot starts the next ready issue without waiting for the others", async () => {
  const { runner, state, tracker, fakeStage } = fixture();
  tracker.issues = async () =>
    [1, 2, 3].map((number) => issue(number, ["toddler", "parallel-safe"]));
  const started: number[] = [];
  const gates = new Map<number, () => void>();
  fakeStage.impl = async (job, _provider, role) => {
    if (role === "implementation") {
      started.push(job.number);
      await new Promise<void>((resolve) => gates.set(job.number, resolve));
    }
    return {
      sha: "reviewed",
      stdout: role === "review" ? report() : "done",
      verification: "",
    };
  };
  const run = runner.run("main");
  await until(() => gates.size === 2);
  const [first, second] = started;
  assert.deepEqual(started.toSorted(), [1, 2]);
  gates.get(first)!();
  await until(() => gates.size === 3);
  assert.equal(started[2], 3);
  assert.equal(state.jobs[first].pr, "https://github.com/example/repo/pull/1");
  assert.equal(state.jobs[second].status, "implementation");
  gates.get(second)!();
  gates.get(3)!();
  const outcome = await run;
  assert.deepEqual(outcome.stop, { kind: "no-available-issues" });
  assert.deepEqual(outcome.attention, []);
  for (const number of [1, 2, 3])
    assert.equal(state.jobs[number].status, "approved");
});

test("a job with no reviewer waits and frees its slot, then resumes when a reviewer has quota", async () => {
  const { runner, state, quotas, tracker, fakeStage } = fixture({
    forge: "none",
  });
  const reviewModels: string[] = Object.values(
    config.roles.review.models,
  ).flatMap(modelList);
  let reviewOpen = false;
  quotas.available = (_name, model?: string) =>
    reviewOpen || !reviewModels.includes(model as string);
  tracker.issues = async () =>
    [1, 2].map((number) => issue(number, ["toddler", "parallel-safe"]));
  const stages: string[] = [];
  let gate!: () => void;
  fakeStage.impl = async (job, _provider, role) => {
    stages.push(`${job.number}-${role}`);
    // Issue 2's implementation outlives issue 1's wait, then opens review quota.
    if (job.number === 2 && role === "implementation") {
      await new Promise<void>((resolve) => (gate = resolve));
      reviewOpen = true;
    }
    return {
      sha: "reviewed",
      stdout: role === "review" ? report() : "done",
      verification: "",
    };
  };
  const run = runner.run("main");
  await until(
    () =>
      stages.includes("2-implementation") &&
      !!gate &&
      !runner.activity.isBusy(1),
  );
  // Issue 1 is waiting at review: not running, not needing attention.
  assert.equal(state.jobs[1].status, "review");
  assert.equal(state.jobs[1].attention, undefined);
  assert.equal(runner.activity.isBusy(1), false);
  gate();
  const outcome = await run;
  assert.ok(stages.includes("1-review") && stages.includes("2-review"));
  assert.equal(state.jobs[1].status, "approved");
  assert.deepEqual(outcome.stop, { kind: "no-available-issues" });
});

test("a failing issue keeps its dependents blocked while the others land", async () => {
  const { runner, state, tracker, fakeStage } = fixture({
    forge: "none",
    landing: "request",
  });
  tracker.issues = async () => [1, 2, 3, 4].map((number) => issue(number));
  // 3 depends on 1, 4 depends on 2.
  tracker.blocked = async (item, landed) =>
    (item.number === 3 && !landed!(1)) || (item.number === 4 && !landed!(2));
  fakeStage.impl = async (job, _provider, role) => {
    if (job.number === 1) throw new Error("stage broke");
    return {
      sha: "reviewed",
      stdout: role === "review" ? report() : "done",
      verification: "",
    };
  };
  const outcome = await runner.run("main");
  assert.equal(state.jobs[1].attention?.reason, "stage-failed");
  assert.equal(state.jobs[2].status, "landed");
  assert.equal(state.jobs[3], undefined);
  assert.equal(state.jobs[4].status, "landed");
  assert.deepEqual(outcome.stop, { kind: "no-available-issues" });
  assert.deepEqual(outcome.landed, [2, 4]);
  assert.ok(outcome.attention.length);
});

test("with nothing able to start, the run sleeps until wakeAt through the injected wait", async () => {
  const { runner, state, quotas, tracker, clock } = fixture();
  tracker.issues = async () => [issue(1)];
  quotas.available = () => false;
  const waits: number[] = [];
  quotas.sleeps = () =>
    waits.length ? [] : [{ reason: "test", kind: "condition" as const }];
  quotas.retryAt = () => (waits.length ? undefined : Date.now() + 60_000);
  clock.wait = async (ms, signal) => {
    // Only the sleep counts; the poll wait is armed while a stage runs.
    if (runner.activity.working.length) return parked(signal);
    waits.push(ms);
    quotas.available = () => true;
  };
  const outcome = await runner.run("main");
  assert.equal(waits.length, 1);
  assert.ok(waits[0] > 0 && waits[0] <= 60_000);
  assert.equal(state.jobs[1].pr, "https://github.com/example/repo/pull/1");
  assert.deepEqual(outcome.stop, { kind: "no-available-issues" });
});

// Both providers read as stopped (resetting 10 minutes out) until `stoppedFor` waits have happened.
function sleepingRun(
  stoppedFor: number,
  onWait?: (interrupt: () => void) => void,
) {
  let now = Math.floor(Date.now() / 1000) * 1000;
  const waits: number[] = [];
  const quotas = new Quotas(config, async () => ({
    ...usage(waits.length < stoppedFor ? 0 : 50),
    fiveHour: {
      remainingPercent: waits.length < stoppedFor ? 0 : 50,
      resetsAt: Math.floor(now / 1000) + 600,
    },
  }));
  const { runner, state, clock, tracker, interrupt } = fixture({}, { quotas });
  tracker.issues = async () => [issue(1)];
  clock.now = () => now;
  clock.wait = async (ms, signal) => {
    // The poll wait is armed while a stage runs; only sleeps move the clock.
    if (runner.activity.working.length) return parked(signal);
    waits.push(ms);
    now += ms;
    onWait?.(interrupt);
  };
  return { runner, state, waits };
}

test("every provider sleeping: the run sleeps until the reset plus a minute, wakes and carries on", async () => {
  const { runner, state, waits } = sleepingRun(1);
  const { outcome, lines } = await captureLog(() => runner.run("main"));
  assert.deepEqual(waits, [660_000]);
  assert.equal(state.jobs[1].status, "approved");
  assert.deepEqual(outcome.attention, []);
  assert.equal(lines.filter((l) => l === "[run] woke").length, 1);
  assert.equal(
    lines.filter((l) =>
      /^\[run\] sleeping until \d\d:\d\d \(codex: reset \d\d:\d\d; claude: reset \d\d:\d\d\)$/.test(
        l,
      ),
    ).length,
    1,
  );
  assert.equal(Math.round(outcome.sleptMs / 60_000), 11);
  assert.deepEqual(outcome.stop, { kind: "no-available-issues" });
});

test("still sleeping on wake: logged once and the run sleeps again", async () => {
  const { runner, state, waits } = sleepingRun(2);
  const { outcome, lines } = await captureLog(() => runner.run("main"));
  assert.deepEqual(waits, [660_000, 660_000]);
  assert.equal(state.jobs[1].status, "approved");
  assert.deepEqual(outcome.attention, []);
  assert.equal(lines.filter((l) => l === "[run] woke").length, 2);
  assert.equal(
    lines.filter((l) => l.startsWith("[run] still sleeping until")).length,
    1,
  );
  assert.equal(Math.round(outcome.sleptMs / 60_000), 22);
  assert.deepEqual(outcome.stop, { kind: "no-available-issues" });
});

test("no work left with one provider sleeping: the run ends instead of sleeping", async () => {
  const quotas = new Quotas(config, async (provider) =>
    usage(provider === "claude" ? 0 : 50),
  );
  const { runner, tracker, clock } = fixture({}, { quotas });
  tracker.issues = async () => [];
  const waits: number[] = [];
  clock.wait = async (ms) => void waits.push(ms);
  const outcome = await runner.run("main");
  assert.deepEqual(waits, []);
  assert.deepEqual(outcome.stop, { kind: "no-available-issues" });
});

test("an interrupt during a sleep ends the run at once and the summary says so", async () => {
  const { runner, state, waits } = sleepingRun(99, (interrupt) => interrupt());
  const outcome = await runner.run("main");
  assert.equal(waits.length, 1);
  assert.equal(state.jobs[1], undefined);
  assert.deepEqual(outcome.stop, { kind: "interrupted-while-sleeping" });
});

test("after a host fault, no further stage starts or delivers", async () => {
  let parsed = 0;
  const { runner, events, state, tracker, fakeStage } = fixture(
    {},
    {
      git:
        (git) =>
        async (file, args = [], options) => {
          // Issue 2's job creation reads the base second.
          if (args[1] === "origin/main" && parsed++ === 1)
            throw Object.assign(new Error("fatal: broken repo"), { code: 128 });
          return git(file, args, options);
        },
    },
  );
  tracker.issues = async () =>
    [1, 2].map((number) => issue(number, ["toddler", "parallel-safe"]));
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  fakeStage.impl = async (job, _provider, role) => {
    if (job.number === 1 && role === "implementation") await gate;
    return {
      sha: "reviewed",
      stdout: role === "review" ? report() : "done",
      verification: "",
    };
  };
  const run = runner.run("main");
  await until(() => runner.control.stopping.aborted);
  release();
  const outcome = await run;
  assert.equal(outcome.stop.kind, "host-error");
  assert.match(
    outcome.stop.kind === "host-error" ? outcome.stop.error.message : "",
    /broken repo/,
  );
  await turn();
  assert.notEqual(state.jobs[1].status, "approved");
  assert.ok(!events.some((event) => event[0] === "open"));
});

test("an approved job labelled on-hold is not delivered", async () => {
  const { runner, events, state, tracker } = fixture();
  tracker.issues = async () => [issue(1, ["on-hold"])];
  state.jobs[1] = {
    number: 1,
    branch: "toddler/issue-1",
    baseBranch: "main",
    baseSha: "base",
    status: "approved",
    reviewRounds: 0,
    mergeFixRounds: 0,
    implementer: "codex",
    reviewer: "claude",
    reviewedSha: "reviewed",
    report: reviewReport(report()),
  };
  const outcome = await runner.run("main");
  assert.equal(state.jobs[1].status, "approved");
  assert.equal(state.jobs[1].attention, undefined);
  assert.equal(state.jobs[1].pr, undefined);
  assert.ok(!events.some((event) => event[0] === "open"));
  assert.deepEqual(outcome.stop, { kind: "no-available-issues" });
});

test("an interrupted run finishes the in-flight stage without starting another", async () => {
  const { runner, events, state, tracker, fakeStage, interrupt } = fixture();
  tracker.issues = async () => [issue(1), issue(2)];
  const stage = fakeStage.impl;
  fakeStage.impl = async (job, provider, role, prompt) => {
    interrupt();
    return stage(job, provider, role, prompt);
  };
  const outcome = await runner.run("main");
  assert.equal(state.jobs[2], undefined);
  assert.equal(state.jobs[1].status, "review");
  assert.ok(!events.some((event) => event[0] === "open"));
  assert.deepEqual(outcome.stop, { kind: "interrupted" });
});

test("forge and tracker failures pause only their issue and the run continues", async () => {
  const { runner, state, tracker, forge } = fixture();
  tracker.issues = async () => [issue(1), issue(2), issue(3)];
  forge.deliver = async (input) => {
    if (input.branch.endsWith("-1"))
      throw new AttentionError("refused", "! [remote rejected] push declined");
    if (input.branch.endsWith("-2")) throw new Error("fetch failed");
    return { state: "waiting", url: "https://github.com/example/repo/pull/3" };
  };
  const outcome = await runner.run("main");
  assert.equal(state.jobs[1].attention?.reason, "refused");
  assert.equal(state.jobs[2].attention?.reason, "stage-failed");
  assert.equal(state.jobs[2].attention?.detail, "fetch failed");
  assert.equal(state.jobs[3].pr, "https://github.com/example/repo/pull/3");
  assert.deepEqual(outcome.stop, { kind: "no-available-issues" });
  assert.ok(outcome.attention.length);
});

test("a single provider is the only one read", async () => {
  const reads: Provider[] = [];
  const single = new Quotas(
    { ...config, providers: ["claude"] },
    async (provider) => {
      reads.push(provider);
      return usage(50);
    },
  );
  await single.refresh();
  assert.deepEqual(reads, ["claude"]);
  assert.equal(single.available("codex"), false);
});

test("single provider reviews itself and resumed implementer remains sticky", async () => {
  const { runner, events, state, forge } = fixture({
    providers: ["claude"],
    forge: "none",
  });
  await isolatedIssues(runner).work(issue(1), "main");
  assert.deepEqual(
    events
      .filter((event) => event[0] === "stage")
      .map((event) => event.slice(1)),
    [
      ["claude", "implementation"],
      ["claude", "review"],
    ],
  );
  const resumed = fixture({
    providers: ["codex", "claude"],
    forge: "none",
  });
  resumed.state.jobs[1] = {
    ...state.jobs[1],
    status: "implementation",
    implementer: "claude",
  };
  await isolatedIssues(resumed.runner).work(issue(1), "main");
  assert.deepEqual(
    resumed.events
      .filter((event) => event[0] === "stage")
      .map((event) => event.slice(1)),
    [
      ["claude", "implementation"],
      ["codex", "review"],
    ],
  );
});

test("implementation -> ranker-picked review -> push exact SHA -> PR without auto-merge by default", async () => {
  const { runner, events, state } = fixture({}, { ranker: alternating() });
  const issues = isolatedIssues(runner);
  await issues.work(issue(1), "main");
  await issues.land(issue(1));
  assert.deepEqual(
    events.filter((event) => event[0] === "stage"),
    [
      ["stage", "codex", "implementation"],
      ["stage", "claude", "review"],
    ],
  );
  const request = events.find((event) => event[0] === "open")!;
  assert.deepEqual(request.slice(1, 5), [
    "toddler/issue-1",
    "reviewed",
    "main",
    "Fix #1: Issue 1",
  ]);
  assert.match(request[5], /Closes #1/);
  assert.equal(state.jobs[1].status, "approved");
  assert.deepEqual(
    events.filter((event) => event[0] === "merge"),
    [],
  );
  assert.ok(!events.some((event) => event.includes("close")));
});

test("pull request reports verification passed without including its output", async () => {
  const { runner, events, fakeStage } = fixture();
  fakeStage.impl = async (_job, _provider, role) => ({
    sha: "reviewed",
    stdout: role === "review" ? report() : "done",
    verification: "verbose test output",
  });
  const issues = isolatedIssues(runner);
  await issues.work(issue(1), "main");
  await issues.land(issue(1));
  const body = events.find((event) => event[0] === "open")![5];
  assert.match(body, /Coordinator verification \(`make check`\): passed\./);
  assert.doesNotMatch(body, /verbose test output/);
});

test("a long verify failure keeps its last lines in attention.detail", async () => {
  const agent = (model: string) => ({
    model,
    buildPrintCommand: () => ({ command: "cli", stdin: "" }),
  });
  const { runner, state } = fixture(
    { verify: "npm test" },
    {
      git: issueOneBranch,
      sandcastle: {
        codex: agent,
        claudeCode: agent,
        createSandbox: async () => ({
          worktreePath: "/fixture",
          close: async () => ({}),
          run: async () => ({ stdout: "done" }),
          exec: async (cmd: string) =>
            cmd === "npm test"
              ? {
                  exitCode: 1,
                  stdout: Array.from(
                    { length: 60 },
                    (_, i) => `  ok ${i + 1} some test name here`,
                  ).join("\n"),
                  stderr:
                    "not ok 61 - the actual failure\nAssertionError: expected 1 to equal 2",
                }
              : { exitCode: 0, stdout: "", stderr: "" },
        }),
      },
    },
  );
  await isolatedIssues(runner).work(issue(1), "main");
  const error = state.jobs[1].attention!.detail;
  assert.ok(error.length > 1000);
  assert.match(
    error,
    /not ok 61 - the actual failure[\s\S]*some test name here/,
  );
  assert.ok(error.endsWith("AssertionError: expected 1 to equal 2"));
});

test("attention detail names an early failure in a long verify", async () => {
  const agent = (model: string) => ({
    model,
    buildPrintCommand: () => ({ command: "cli", stdin: "" }),
  });
  const { runner, state } = fixture(
    { verify: "npm test" },
    {
      git: issueOneBranch,
      sandcastle: {
        codex: agent,
        claudeCode: agent,
        createSandbox: async () => ({
          worktreePath: "/fixture",
          close: async () => ({}),
          run: async () => ({ stdout: "done" }),
          exec: async (cmd: string) =>
            cmd === "npm test"
              ? {
                  exitCode: 1,
                  stdout: [
                    "not ok 1 - early failure",
                    "  ---",
                    "  error: boom",
                    "  ...",
                    ...Array.from(
                      { length: 3000 },
                      (_, i) => `ok ${i + 2} - passed`,
                    ),
                    "# fail 1",
                  ].join("\n"),
                  stderr: "",
                }
              : { exitCode: 0, stdout: "", stderr: "" },
        }),
      },
    },
  );
  await isolatedIssues(runner).work(issue(1), "main");
  assert.match(
    state.jobs[1].attention!.detail,
    /not ok 1 - early failure[\s\S]*error: boom[\s\S]*# fail 1/,
  );
});

test("local issues skip closed and blocked files, never call GitHub, and stop on a local branch with forge none", async () => {
  const root = mkdtempSync(join(tmpdir(), "toddler-local-"));
  try {
    mkdirSync(join(root, ".sandcastle/specs/1-a/issues"), { recursive: true });
    mkdirSync(join(root, ".sandcastle/specs/2-b/issues"), { recursive: true });
    const write = (name: string, text: string) =>
      writeFileSync(join(root, ".sandcastle/specs", name), text);
    write("1-a/spec.md", "The spec, not an issue");
    write("1-a/issues/1-done.md", "---\nstatus: closed\n---\n");
    write(
      "2-b/issues/2-open.md",
      "---\nlabels: [toddler]\nblocked_by: [1]\n---\nDo it",
    );
    write(
      "1-a/issues/3-waits.md",
      "---\nlabels: [toddler]\nblocked_by: [2]\n---\n",
    );
    const { runner, events, state, forge } = fixture(
      { issues: "files", forge: "none" },
      { root, tracker: new FilesTracker(root) },
    );
    const candidates = await runner.planning.candidates();
    assert.deepEqual(
      candidates.map((issue) => issue.number),
      [2],
    );
    await isolatedIssues(runner).work(candidates[0], "main");
    assert.equal(state.jobs[2].status, "approved");
    assert.equal(state.jobs[2].branch, "toddler/local-2");
    assert.ok(
      events.some((event) => event[1] === "rev-parse" && event[2] === "main"),
      "offline jobs start from the local branch",
    );
    assert.ok(
      !events.some((event) => event.some((arg) => arg.startsWith("origin"))),
    );
    assert.ok(
      !events.some((event) => event[0] === "open" || event[0] === "merge"),
    );
    assert.deepEqual(
      (await runner.planning.candidates()).map((issue) => issue.number),
      [],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("local issues with a forge open a PR that does not close a GitHub issue", async () => {
  const { runner, events, state } = fixture({ issues: "files" });
  const issues = isolatedIssues(runner);
  await issues.work(issue(7), "codex", "main");
  await issues.land(issue(7));
  assert.equal(state.jobs[7].status, "approved");
  const create = events.find((event) => event[0] === "open")!;
  assert.equal(create[1], "toddler/local-7");
  assert.equal(create[2], "reviewed");
  assert.equal(create[4], "Fix local issue 7: Issue 7");
  assert.doesNotMatch(create[5], /Closes #7/);
});

test("quota interruption transfers unfinished implementation and uses remaining provider's reviewer role", async () => {
  const { runner, events, quotas, state, fakeStage } = fixture();
  let codexEnabled = true;
  quotas.available = (name: Provider) => name !== "codex" || codexEnabled;
  fakeStage.impl = async (_job, provider, role) => {
    events.push(["stage", provider, role]);
    if (provider === "codex") {
      codexEnabled = false;
      throw new Error("quota abort");
    }
    return {
      sha: "reviewed",
      stdout: role === "review" ? report() : "done",
      verification: "",
    };
  };
  await isolatedIssues(runner).work(issue(1), "main");
  assert.deepEqual(
    events.filter((event) => event[0] === "stage"),
    [
      ["stage", "codex", "implementation"],
      ["stage", "claude", "implementation"],
      ["stage", "claude", "review"],
    ],
  );
  assert.equal(state.jobs[1].status, "approved");
  assert.equal(state.jobs[1].branch, "toddler/issue-1");
});

test("a ranking failure while filling stops the run and releases every reservation", async () => {
  const { loadRanker } = await import("../../src/domain/rankers/index.ts");
  const path = "tests/fixtures/ranking/throw.js";
  const configured = { ...config, ranking: path };
  const throwingRanker = await loadRanker(process.cwd(), configured);
  // Issue 1 gets its provider; ranking then fails for issue 2 in the same fill.
  let calls = 0;
  const { runner, state, fakeStage, tracker } = fixture(configured, {
    ranker: (input) =>
      ++calls === 2
        ? throwingRanker(input)
        : input.candidates.map(({ provider }) => provider),
  });
  tracker.issues = async () => [
    issue(1, ["toddler", "parallel-safe"]),
    issue(2, ["toddler", "parallel-safe"]),
  ];
  let staged = false;
  fakeStage.impl = async () => {
    staged = true;
    throw new Error("unexpected stage");
  };
  const outcome = await runner.run("main");
  assert.equal(outcome.stop.kind, "host-error");
  assert.ok(
    outcome.stop.kind === "host-error" &&
      outcome.stop.error.message.includes(path),
  );
  assert.equal(staged, false);
  assert.equal(state.jobs[2], undefined);
  for (const provider of providers)
    assert.equal(runner.agents.scheduler.running(provider), 0);
});

test("no available issue or quota terminates without starting agents", async () => {
  const { runner, events, quotas, tracker } = fixture();
  tracker.issues = async () => [];
  await runner.run("main");
  quotas.available = () => false;
  tracker.issues = async () => [issue(1)];
  await runner.run("main");
  assert.deepEqual(
    events.filter((event) => event[0] !== "git"),
    [
      ["base", "main"],
      ["base", "main"],
    ],
  );
});

test("each round refreshes the base", async () => {
  const { runner, events, tracker } = fixture({ issues: "files" });
  tracker.issues = async () => [];
  await runner.run("main");
  assert.deepEqual(
    events.filter((event) => event[0] !== "git"),
    [["base", "main"]],
  );
  const offline = fixture({ issues: "files", forge: "none" });
  offline.tracker.issues = async () => [];
  await offline.runner.run("main");
  assert.deepEqual(
    offline.events.filter((event) => event[0] !== "git"),
    [["base", "main"]],
  );
});

test("every configured model sleeping from scoped weekly readings: nothing starts and the run sleeps", async () => {
  const scopedConfig = {
    ...config,
    roles: {
      ...config.roles,
      implementation: {
        ...config.roles.implementation,
        models: { codex: "codex-a", claude: "claude-fable" },
      },
      review: {
        ...config.roles.review,
        models: { codex: "codex-b", claude: "claude-fable" },
      },
    },
  };
  const quotas = new Quotas(scopedConfig, async (provider) => ({
    ...usage(50),
    weeklyByModel: Object.fromEntries(
      (provider === "codex" ? ["codex-a", "codex-b"] : ["Fable"]).map(
        (model) => [model, { remainingPercent: 10, resetsAt: null }],
      ),
    ),
  }));
  const { runner, events, interrupt, clock, tracker } = fixture(scopedConfig, {
    quotas,
  });
  // Interrupt at the first sleep so the run ends.
  clock.wait = async () => {
    interrupt();
  };
  tracker.issues = async () => [issue(1)];
  await runner.run("main");
  assert.deepEqual(
    events.filter((event) => event[0] !== "git"),
    [["base", "main"]],
  );
});

test("same provider/role stages for different issues overlap", async () => {
  const { runner, fakeStage } = fixture();
  let active = 0;
  let finishFirst!: () => void;
  const firstDone = new Promise<void>((resolve) => {
    finishFirst = resolve;
  });
  fakeStage.impl = async () => {
    active++;
    await firstDone;
    active--;
    return { stdout: "", sha: "", verification: "" };
  };
  const reserve = () =>
    runner.agents.scheduler.reserve(
      "codex",
      modelList(config.roles.implementation.models.codex)[0],
    );
  const first = runner.agents.stage({
    job: fake<Job>({ number: 1 }),
    role: "implementation",
    prompt: savedPrompt("task"),
    reservation: reserve(),
  });
  const second = runner.agents.stage({
    job: fake<Job>({ number: 2 }),
    role: "implementation",
    prompt: savedPrompt("task"),
    reservation: reserve(),
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  try {
    assert.equal(active, 2);
  } finally {
    finishFirst();
    await Promise.all([first, second]);
  }
});

test("runner uses tracker and forge seams and skips finished, busy or flagged issues before blocker checks", async () => {
  const checked: number[] = [];
  const { runner, state } = fixture(
    {},
    {
      tracker: {
        ...fakeTracker(false),
        issues: async () => [1, 2, 3, 4, 5, 6].map((number) => issue(number)),
        blocked: async (item) => {
          checked.push(item.number);
          return item.number === 4;
        },
        comments: async () => [],
        spec: async () => {
          throw new Error("unused");
        },
        requestReference: (item) => ({
          ref: `#${item.number}`,
          closes: `Closes #${item.number}\n\n`,
        }),
        branch: (number) => `toddler/issue-${number}`,
        close: async () => undefined,
      },
      forge: {
        base: async () => ({ branch: "main", ref: "origin/main" }),
        request: { name: "pull request" },
        hasRequest: async (branch) => branch.endsWith("3"),
        poll: async ({ branch }) => ({
          state: branch.endsWith("3") ? "landed" : "none",
        }),
        deliver: async () => ({ state: "waiting", url: "url" }),
        doctorChecks: () => [],
      },
    },
  );
  state.jobs[1] = {
    status: "implementation",
    attention: {
      reason: "stage-failed",
      detail: "x",
      at: new Date().toISOString(),
    },
  } as Job;
  state.jobs[2] = { status: "landed" } as Job;
  runner.activity.beginWork(issue(5));
  state.jobs[6] = {
    status: "review",
    attention: { reason: "stage-failed", detail: "old", at: "2000-01-01" },
  } as Job;
  assert.deepEqual(
    (await runner.planning.candidates()).map((item) => item.number),
    [6],
  );
  assert.deepEqual(checked, [4, 6]);
});

test("new jobs start from the ref returned by the forge", async () => {
  const { runner, state, events, forge } = fixture({ forge: "none" });
  forge.base = async () => ({ branch: "main", ref: "refs/forge/base" });
  await isolatedIssues(runner).work(issue(1), "main");
  assert.ok(
    events.some(
      (event) => event[1] === "rev-parse" && event[2] === "refs/forge/base",
    ),
  );
  assert.equal(state.jobs[1].baseSha, "reviewed");
});
