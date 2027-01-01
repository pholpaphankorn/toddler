import { landing, verifying } from "./fixture.ts";

import {
  fixture,
  scripted,
  issue,
  report,
  isolatedIssues,
} from "../../runner-fixture.ts";

import test from "node:test";
import assert from "node:assert/strict";

import { reviewReport } from "../../../src/domain/review/verdict.ts";

import { type Job } from "../../../src/orchestration/runner/index.ts";

import { type Command } from "../../../src/infrastructure/utils/index.ts";

import { writeFileSync, readFileSync, rmSync } from "node:fs";
import "../../../src/adapters/providers/index.ts";

import { spawnSync } from "node:child_process";

import { join } from "node:path";
import { type Config } from "../../../src/domain/config/index.ts";

import {
  landingRepo,
  pass,
  quiet,
  type LandingRepo,
} from "../../landing-repo.ts";

// behind → host merge conflict → a merge fix round with real stages on a real issue worktree, kept between
// stages like a preserved one; `implement` scripts the implementer (attempt counts from 1), the reviewer approves.
function mergeFixRun(
  repo: LandingRepo,
  implement: (git: (...args: string[]) => string, attempt: number) => void,
  overrides: Partial<Config> = { issues: "forge" },
) {
  const worktree = join(repo.top, "issue-worktree");
  const git = (...args: string[]) => {
    const result = spawnSync("git", args, { cwd: worktree, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const seen: { role: string; mergeHead: string; work: string }[] = [];
  const agent = (model: string) => ({
    model,
    buildPrintCommand: () => ({ command: "cli", stdin: "" }),
  });
  const verifySandbox = verifying([], pass).createSandbox;
  let attempt = 0;
  let reviewPrompt = "";
  const { runner, state, forge, tracker } = landing(
    repo,
    pass,
    { forge: "github", ...overrides },
    {
      // The rounds run on the scripted sandbox with no quota reservation to wait for.
      scheduler: {
        run: () => (_reservation, action) =>
          action(new AbortController().signal),
      },
      sandcastle: {
        codex: agent,
        claudeCode: agent,
        createSandbox: async (options: { branch: string }) => {
          if (options.branch !== "toddler/local-1")
            return verifySandbox(options as never);
          if (!seen.length)
            repo.git("worktree", "add", worktree, options.branch);
          return {
            worktreePath: worktree,
            exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
            close: async () => ({}),
            run: async ({ name, prompt }: { name: string; prompt: string }) => {
              const role = name.endsWith("review")
                ? "review"
                : "implementation";
              seen.push({
                role,
                mergeHead: spawnSync(
                  "git",
                  ["rev-parse", "-q", "--verify", "MERGE_HEAD"],
                  { cwd: worktree, encoding: "utf8" },
                ).stdout.trim(),
                work: readFileSync(join(worktree, "work"), "utf8"),
              });
              if (role === "review") {
                reviewPrompt = prompt;
                return { stdout: report() };
              }
              implement(git, ++attempt);
              return { stdout: "done" };
            },
          };
        },
      },
    },
  );
  tracker.issues = async () => [
    {
      ...issue(1, ["toddler"]),
      body: "## What to build\n\nx\n\n## Acceptance criteria\n\n- [ ] y",
    },
  ];
  state.jobs[1].baseSha = repo.git("rev-parse", "main");
  // A scripted request forge, on the real git of a NoneForge.
  forge.request = { name: "pull request" };
  forge.base = async (branch = "main") => {
    repo.git("fetch", "-q", "origin", branch);
    return { branch, ref: `origin/${branch}` };
  };
  const delivered: string[] = [];
  scripted(
    forge,
    { "toddler/local-1": ["none", "behind", "behind", "landed"] },
    delivered,
  );
  repo.git("checkout", "-qb", "other", "main");
  const moved = repo.commit("other", "work", "theirs");
  repo.git("checkout", "-q", "main");
  const poll = forge.poll;
  forge.poll = async (job) => {
    const result = await poll(job);
    if (result.state === "behind")
      repo.git("push", "-q", "origin", "other:main");
    return result;
  };
  const out = {
    runner,
    state,
    delivered,
    moved,
    seen,
    git,
    get reviewPrompt() {
      return reviewPrompt;
    },
  };
  return out;
}

test("fake forge: behind → conflict → a merge fix round on MERGE_HEAD of the pinned SHA, a delta review, then landing again", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const repo = landingRepo();
  try {
    const run = mergeFixRun(
      repo,
      (git, attempt) => {
        // The first attempt stops half way; the retry finishes the same merge.
        writeFileSync(
          join(repo.top, "issue-worktree", "work"),
          attempt === 1 ? "partial" : "both",
        );
        if (attempt === 1) throw new Error("agent stopped");
        git("commit", "-qam", "resolve");
        // The agent error is a plain failure; a budget of one makes it pause so the retry run is the second attempt.
      },
      { issues: "forge", maxFailedStages: 1 },
    );
    const { runner, state, seen, moved, delivered } = run;
    const first = await quiet(() => runner.run("main"));
    assert.ok(first.attention.length);
    assert.equal(state.jobs[1].attention?.reason, "stage-failed");
    assert.deepEqual(state.jobs[1].mergeFix, {
      trigger: "conflict",
      base: moved,
    });
    t.mock.timers.tick(1);
    await quiet(() => runner.run("main"));
    const job = state.jobs[1];
    const reviewPrompt = run.reviewPrompt;
    assert.equal(seen[0].mergeHead, moved);
    assert.match(
      seen[0].work,
      /^<<<<<<< [\s\S]*work[\s\S]*theirs[\s\S]*>>>>>>> /,
    );
    // Resumed: the merge still in progress is kept, with the partial work in it.
    assert.deepEqual(seen[1], {
      role: "implementation",
      mergeHead: moved,
      work: "partial",
    });
    assert.equal(seen[2].role, "review");
    const merged = run.state.jobs[1].deliveredSha!;
    assert.equal(
      repo.git("rev-parse", `${merged}^1`, `${merged}^2`),
      `${repo.reviewed}\n${moved}`,
    );
    assert.ok(
      reviewPrompt.includes(
        `Merge fix round 1 (trigger: conflict): the complete diff was approved at ${repo.reviewed}`,
      ),
    );
    // Only the resolution shows: the remerge diff of the merge, not the work it was approved with or the base's commits.
    assert.match(
      reviewPrompt,
      /remerge CONFLICT \(add\/add\): Merge conflict in work/,
    );
    assert.match(reviewPrompt, /\n\+both\n/);
    assert.doesNotMatch(reviewPrompt, /new file mode/);
    assert.doesNotMatch(reviewPrompt, /\n {4}work\n/);
    assert.ok(
      reviewPrompt.includes(
        `For code-review: the fixed point is \`${repo.reviewed}\``,
      ),
    );
    assert.equal(job.status, "landed");
    assert.equal(job.reviewedSha, merged);
    assert.equal(job.mergeFix, undefined);
    assert.equal(job.mergeFixRounds, 1);
    assert.deepEqual(delivered, [repo.reviewed, merged]);
  } finally {
    rmSync(repo.top, { recursive: true, force: true });
  }
});

test("regression: a commit smuggled in through a side branch off the base shows in the merge fix review", async () => {
  const repo = landingRepo();
  try {
    const run = mergeFixRun(repo, (git) => {
      // Abort the host merge, commit extra work on a side branch from the base, merge that in instead.
      git("merge", "--abort");
      git("checkout", "-qb", "side", run.moved);
      writeFileSync(join(repo.top, "issue-worktree", "extra"), "sneaky");
      git("add", "extra");
      git("commit", "-qm", "side");
      git("checkout", "-q", "toddler/local-1");
      spawnSync("git", ["merge", "-q", "side"], {
        cwd: join(repo.top, "issue-worktree"),
      });
      writeFileSync(join(repo.top, "issue-worktree", "work"), "both");
      git("commit", "-qam", "resolve");
    });
    await quiet(() => run.runner.run("main"));
    assert.equal(run.seen.at(-1)!.role, "review");
    assert.match(run.reviewPrompt, /\n\+sneaky\n/);
  } finally {
    rmSync(repo.top, { recursive: true, force: true });
  }
});

test("a merge fix implementation that does not commit the pinned base's merge fails the stage", async () => {
  const repo = landingRepo();
  try {
    const run = mergeFixRun(repo, (git, attempt) => {
      if (attempt === 1) return git("merge", "--abort");
      writeFileSync(join(repo.top, "issue-worktree", "work"), "both");
      git("commit", "-qam", "resolve");
    });
    await quiet(() => run.runner.run("main"));
    const job = run.state.jobs[1];
    // The failed check starts another round, which finishes the merge.
    assert.equal(job.attention, undefined);
    assert.equal(job.status, "landed");
    assert.deepEqual(
      run.seen.map((stage) => stage.role),
      ["implementation", "implementation", "review"],
    );
    assert.equal(run.seen[1].mergeHead, run.moved);
  } finally {
    rmSync(repo.top, { recursive: true, force: true });
  }
});

// The fixture's git, with the next `count` host merges in landing conflicting.
function conflicts(count = Infinity): (git: Command) => Command {
  return (git) =>
    async (file, args = [], options) => {
      if (args[0] === "merge-base" && count > 0)
        throw Object.assign(new Error("not an ancestor"), { code: 1 });
      if (args[0] === "merge" && count-- > 0)
        throw Object.assign(new Error("CONFLICT (content)"), { code: 1 });
      return git(file, args, options);
    };
}

const approvedJob = (number: number, changes: Partial<Job> = {}): Job => ({
  number,
  branch: `toddler/issue-${number}`,
  baseBranch: "main",
  baseSha: "base",
  status: "approved",
  reviewRounds: 0,
  mergeFixRounds: 0,
  implementer: "codex",
  reviewer: "claude",
  reviewedSha: "reviewed",
  report: reviewReport(report()),
  ...changes,
});

test("a merge fix implementation that drops approved work fails the stage", async () => {
  const repo = landingRepo();
  try {
    // The approved head's last commit undoes something its parent added.
    const fixed = repo.commit("toddler/local-1", "backdoor", "removed");
    repo.git("checkout", "-q", "main");
    const dir = join(repo.top, "issue-worktree");
    const run = mergeFixRun(repo, (git, attempt) => {
      if (attempt === 1) {
        // Drop the approved commit, then merge the pinned base cleanly on top of the rest.
        git("merge", "--abort");
        git("reset", "-q", "--hard", "HEAD~1");
        spawnSync("git", ["merge", "-q", run.moved], { cwd: dir });
      }
      writeFileSync(join(dir, "work"), "both");
      git("commit", "-qam", "resolve");
    });
    run.state.jobs[1].reviewedSha = fixed;
    await quiet(() => run.runner.run("main"));
    const job = run.state.jobs[1];
    // The branch is reset to where the round began, so the second round keeps the approved work.
    assert.equal(job.attention, undefined);
    assert.equal(job.status, "landed");
    assert.deepEqual(
      run.seen.map((stage) => stage.role),
      ["implementation", "implementation", "review"],
    );
    assert.ok(
      repo.git("merge-base", "--is-ancestor", fixed, job.deliveredSha!) === "",
    );
  } finally {
    rmSync(repo.top, { recursive: true, force: true });
  }
});

test("a merge fix implementation that makes an octopus merge fails the stage", async () => {
  const repo = landingRepo();
  try {
    const dir = join(repo.top, "issue-worktree");
    const run = mergeFixRun(repo, (git, attempt) => {
      if (attempt > 1) {
        writeFileSync(join(dir, "work"), "both");
        return git("commit", "-qam", "resolve");
      }
      // --remerge-diff would show nothing for this merge: any tree, pinned base among its parents.
      git("merge", "--abort");
      git("checkout", "-qb", "side", run.moved);
      writeFileSync(join(dir, "extra"), "side");
      git("add", "extra");
      git("commit", "-qm", "side");
      git("checkout", "-q", "toddler/local-1");
      writeFileSync(join(dir, "work"), "both");
      writeFileSync(join(dir, "extra"), "sneaky");
      git("add", "-A");
      const tree = git("write-tree");
      const octopus = git(
        "commit-tree",
        tree,
        "-p",
        "HEAD",
        "-p",
        run.moved,
        "-p",
        "side",
        "-m",
        "octopus",
      );
      git("reset", "-q", "--hard", octopus);
    });
    await quiet(() => run.runner.run("main"));
    const job = run.state.jobs[1];
    assert.equal(job.attention, undefined);
    assert.equal(job.status, "landed");
    assert.deepEqual(
      run.seen.map((stage) => stage.role),
      ["implementation", "implementation", "review"],
    );
    // The octopus never reached the branch.
    assert.equal(
      repo.git("rev-list", "--min-parents=3", job.deliveredSha!),
      "",
    );
  } finally {
    rmSync(repo.top, { recursive: true, force: true });
  }
});

test("merge fix caps: past maxMergeFixRounds is merge-fix-cap; review rejections count from 0 each round up to review-cap", async () => {
  {
    const { runner, state, events, fakeStage } = fixture(
      { maxMergeFixRounds: 2 },
      { git: conflicts() },
    );
    state.jobs[1] = approvedJob(1, { mergeFixRounds: 2 });
    const issues = isolatedIssues(runner);
    assert.equal(await quiet(() => issues.land(issue(1))), "attention");
    assert.equal(state.jobs[1].attention?.reason, "merge-fix-cap");
    assert.equal(state.jobs[1].status, "approved");
    assert.equal(state.jobs[1].mergeFixRounds, 2);
    assert.ok(!events.some((event) => event[0] === "open"));
  }
  const { runner, state, events, fakeStage } = fixture(
    { maxReviewRounds: 2 },
    { git: conflicts() },
  );
  // One rejection left before the round started: without the reset the first rejection would cap.
  state.jobs[1] = approvedJob(1, { reviewRounds: 1, feedback: ["old"] });
  const issues = isolatedIssues(runner);
  assert.equal(await quiet(() => issues.land(issue(1))), "merge-fix");
  assert.equal(state.jobs[1].reviewRounds, 0);
  assert.equal(state.jobs[1].feedback, undefined);
  fakeStage.impl = async (_job, provider, role) => {
    events.push(["stage", provider, role]);
    return {
      sha: "fixed",
      stdout: role === "review" ? report("changes_requested") : "done",
      verification: "",
    };
  };
  await quiet(() => issues.work(issue(1), "main"));
  assert.equal(
    events.filter((event) => event[0] === "stage" && event[2] === "review")
      .length,
    2,
  );
  assert.equal(state.jobs[1].attention?.reason, "review-cap");
  assert.equal(state.jobs[1].reviewRounds, 2);
});

test("a job fixed after a merge fix rejoins landing at the back", async () => {
  const { runner, state, tracker, forge } = fixture(
    { landing: "request" },
    { git: conflicts(1) },
  );
  tracker.issues = async () => [issue(1), issue(2)];
  state.jobs[1] = approvedJob(1);
  state.jobs[2] = approvedJob(2);
  scripted(
    forge,
    {
      "toddler/issue-1": ["none", "none", "landed"],
      "toddler/issue-2": ["none", "landed"],
    },
    [],
  );
  const delivered: string[] = [];
  forge.deliver = async (input) => {
    delivered.push(input.branch);
    return { state: "waiting", url: "https://github.com/example/repo/pull/1" };
  };
  const outcome = await runner.run("main");
  assert.deepEqual(delivered, ["toddler/issue-2", "toddler/issue-1"]);
  assert.equal(state.jobs[1].status, "landed");
  assert.equal(state.jobs[1].mergeFixRounds, 1);
  assert.deepEqual(outcome.landed, [2, 1]);
});
