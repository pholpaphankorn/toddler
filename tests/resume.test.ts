import test from "node:test";
import assert from "node:assert/strict";
import { fixture, issue, stub } from "./runner-fixture.ts";
import { summarize } from "../src/outcome.ts";

// A fresh checkout: no state, a fake forge holding what the remote has.
function fresh(
  open: { branch: string; head?: string }[],
  remote: string[],
  requested: string[] = [],
  landing: "request" | "push" = "request",
) {
  const { runner, state, events } = fixture({ landing });
  const git = runner.gitCommand;
  const run: typeof git = async (file, args = [], options) => {
    if (args[0] === "ls-remote")
      return remote.map((b) => `abc\trefs/heads/${b}`).join("\n");
    return git(file, args, options);
  };
  runner.gitCommand = run;
  runner.forge.openRequests = async () =>
    open.map((item) => ({
      branch: item.branch,
      url: `https://example/pull/${item.branch}`,
      head: item.head ?? "reviewed",
      base: "main",
    }));
  runner.forge.hasRequest = async (branch) => requested.includes(branch);
  runner.forge.poll = async () => ({ state: "landed" });
  return { runner, state, events };
}

test("an open toddler request is adopted and landed without redoing its stage", async () => {
  const { runner, state, events } = fresh(
    [{ branch: "toddler/issue-7" }],
    ["toddler/issue-7"],
  );
  runner.tracker.issues = async () => [issue(7)];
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
  const { runner, events } = fresh(
    [],
    ["toddler/issue-3", "feature/mine", "toddler/other"],
  );
  const pushes: string[][] = [];
  const git = runner.gitCommand;
  runner.gitCommand = async (file, args = [], options) => {
    if (args[0] === "push") pushes.push(args);
    return git(file, args, options);
  };
  runner.tracker.issues = async () => [];
  const outcome = await runner.run("main");
  assert.deepEqual(pushes, [["push", "origin", "--delete", "toddler/issue-3"]]);
  assert.ok(!pushes.flat().some((arg) => /force|^-f$|^\+/.test(arg)));
  assert.deepEqual(outcome.resumed?.deleted, ["toddler/issue-3"]);
  void events;
});

test("an issue with no request and no state is started again", async () => {
  const { runner, state } = fresh([], []);
  runner.tracker.issues = async () => [issue(5)];
  const outcome = await runner.run("main");
  assert.ok(state.jobs[5]);
  assert.deepEqual(outcome.resumed?.restarted, [5]);
  stub(runner);
});

test("with existing state nothing is resumed", async () => {
  const { runner, state } = fresh([{ branch: "toddler/issue-9" }], []);
  state.jobs[1] = {
    number: 1,
    branch: "toddler/issue-1",
    baseBranch: "main",
    baseSha: "base",
    status: "landed",
    reviewRounds: 0,
    mergeFixRounds: 0,
  };
  runner.tracker.issues = async () => [];
  const outcome = await runner.run("main");
  assert.equal(outcome.resumed, undefined);
  assert.equal(state.jobs[9], undefined);
});

test("fresh checkout recovers held parent controls requests in request and push mode", async () => {
  for (const mode of ["request", "push"] as const) {
    const { runner, state } = fresh(
      [{ branch: "toddler/issue-7", head: "head7" }],
      [],
      [],
      mode,
    );
    const original = runner.git.bind(runner);
    runner.git = async (args, cwd) => {
      if (args[0] === "diff") return ".sandcastle/config.json";
      if (args[0] === "ls-tree") return ".sandcastle/config.json";
      if (args[0] === "show")
        return args[1].startsWith("head7:") ? '{"parentControl":{}}' : "{}";
      return original(args, cwd);
    };
    await runner.resume("main");
    assert.match(state.jobs[7].holdReason!, /waiting for phol to merge/);
    assert.equal(state.jobs[7].holdReviewedSha, "head7");
  }
});

test("an adopted request records where its head forked from a moved base", async () => {
  const { runner, state } = fresh(
    [{ branch: "toddler/issue-8", head: "head8" }],
    ["toddler/issue-8"],
  );
  const git = runner.gitCommand;
  runner.gitCommand = async (file, args = [], options) => {
    if (args[0] === "merge-base" && args[2] === "head8") return "fork8\n";
    if (args[0] === "rev-parse") return "tip";
    return git(file, args, options);
  };
  runner.tracker.issues = async () => [issue(8)];
  await runner.run("main");
  assert.equal(state.jobs[8].baseSha, "fork8");
});

test("landing push adopts no open request and deletes no branch: their heads were never reviewed here", async () => {
  const { runner, state } = fresh(
    [{ branch: "toddler/issue-7" }],
    ["toddler/issue-7", "toddler/issue-8"],
    [],
    "push",
  );
  const pushes: string[][] = [];
  const git = runner.gitCommand;
  runner.gitCommand = async (file, args = [], options) => {
    if (args[0] === "push") pushes.push(args);
    return git(file, args, options);
  };
  await runner.resume("main");
  assert.deepEqual(state.jobs, {});
  assert.deepEqual(pushes, []);
});
