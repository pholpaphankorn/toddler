import test from "node:test";
import assert from "node:assert/strict";
import { fixture, issue } from "./runner-fixture.ts";
import { summarize } from "../src/domain/outcome/index.ts";
import type { Command } from "../src/infrastructure/utils/index.ts";

// A fresh checkout: no state, a fake forge holding what the remote has. `wrap` answers some git commands itself.
function fresh(
  open: { branch: string; head?: string }[],
  remote: string[],
  requested: string[] = [],
  landing: "request" | "push" = "request",
  wrap: (next: Command) => Command = (next) => next,
) {
  const { runner, state, events, tracker, forge, fakeStage } = fixture(
    { landing },
    {
      git: (next) =>
        wrap(async (file, args = [], options) => {
          if (args[0] === "ls-remote")
            return remote.map((b) => `abc\trefs/heads/${b}`).join("\n");
          return next(file, args, options);
        }),
    },
  );
  forge.openRequests = async () =>
    open.map((item) => ({
      branch: item.branch,
      url: `https://example/pull/${item.branch}`,
      head: item.head ?? "reviewed",
      base: "main",
    }));
  forge.hasRequest = async (branch) => requested.includes(branch);
  forge.poll = async () => ({ state: "landed" });
  return { runner, state, events, tracker, fakeStage };
}

test("an open toddler request is adopted and landed without redoing its stage", async () => {
  const { runner, state, events, tracker } = fresh(
    [{ branch: "toddler/issue-7" }],
    ["toddler/issue-7"],
  );
  tracker.issues = async () => [issue(7)];
  const outcome = await runner.run("main");
  assert.equal(state.jobs[7].status, "landed");
  assert.ok(!events.some((event) => event[0] === "stage"));
  assert.deepEqual(outcome.landed, [7]);
  assert.deepEqual(outcome.resumed, {
    adopted: [7],
    deleted: [],
    restarted: [],
  });
  assert.match(summarize(outcome).lines.join("\n"), /adopted #7; deleted none/);
});

test("a toddler branch with no request is deleted plainly; a person's branch is left alone", async () => {
  const pushes: string[][] = [];
  const { runner, events, tracker } = fresh(
    [],
    ["toddler/issue-3", "feature/mine", "toddler/other"],
    [],
    "request",
    (next) =>
      async (file, args = [], options) => {
        if (args[0] === "push") pushes.push(args);
        return next(file, args, options);
      },
  );
  tracker.issues = async () => [];
  const outcome = await runner.run("main");
  assert.deepEqual(pushes, [["push", "origin", "--delete", "toddler/issue-3"]]);
  assert.ok(!pushes.flat().some((arg) => /force|^-f$|^\+/.test(arg)));
  assert.deepEqual(outcome.resumed?.deleted, ["toddler/issue-3"]);
  void events;
});

test("an issue with no request and no state is started again", async () => {
  const { runner, state, tracker, fakeStage } = fresh([], []);
  tracker.issues = async () => [issue(5)];
  const outcome = await runner.run("main");
  assert.ok(state.jobs[5]);
  assert.deepEqual(outcome.resumed?.restarted, [5]);
  fakeStage;
});

test("with existing state nothing is resumed", async () => {
  const { runner, state, tracker } = fresh([{ branch: "toddler/issue-9" }], []);
  state.jobs[1] = {
    number: 1,
    branch: "toddler/issue-1",
    baseBranch: "main",
    baseSha: "base",
    status: "landed",
    reviewRounds: 0,
    mergeFixRounds: 0,
  };
  tracker.issues = async () => [];
  const outcome = await runner.run("main");
  assert.equal(outcome.resumed, undefined);
  assert.equal(state.jobs[9], undefined);
});

test("fresh checkout recovers held Parent Controls requests in request and push mode", async () => {
  for (const mode of ["request", "push"] as const) {
    const { runner, state } = fresh(
      [{ branch: "toddler/issue-7", head: "head7" }],
      [],
      [],
      mode,
      (next) =>
        async (file, args = [], options) => {
          if (args[0] === "diff") return ".sandcastle/config.json";
          if (args[0] === "ls-tree") return ".sandcastle/config.json";
          if (args[0] === "show")
            return args[1].startsWith("head7:") ? '{"parentControl":{}}' : "{}";
          return next(file, args, options);
        },
    );
    runner.backlog.begin("main");
    await runner.backlog.resume();
    assert.match(state.jobs[7].holdReason!, /waiting for phol to merge/);
    assert.equal(state.jobs[7].holdReviewedSha, "head7");
  }
});

test("an adopted request records where its head forked from a moved base", async () => {
  const { runner, state, tracker } = fresh(
    [{ branch: "toddler/issue-8", head: "head8" }],
    ["toddler/issue-8"],
    [],
    "request",
    (next) =>
      async (file, args = [], options) => {
        if (args[0] === "merge-base" && args[2] === "head8") return "fork8\n";
        if (args[0] === "rev-parse") return "tip";
        return next(file, args, options);
      },
  );
  tracker.issues = async () => [issue(8)];
  await runner.run("main");
  assert.equal(state.jobs[8].baseSha, "fork8");
});

test("landing push adopts no open request and deletes no branch: their heads were never reviewed here", async () => {
  const pushes: string[][] = [];
  const { runner, state } = fresh(
    [{ branch: "toddler/issue-7" }],
    ["toddler/issue-7", "toddler/issue-8"],
    [],
    "push",
    (next) =>
      async (file, args = [], options) => {
        if (args[0] === "push") pushes.push(args);
        return next(file, args, options);
      },
  );
  runner.backlog.begin("main");
  await runner.backlog.resume();
  assert.deepEqual(state.jobs, {});
  assert.deepEqual(pushes, []);
});
