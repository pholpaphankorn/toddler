import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixture, issue, report } from "../runner-fixture.ts";
import { landingRepo } from "../landing-repo.ts";
import { command } from "../../src/infrastructure/utils/index.ts";
import type { Job } from "../../src/orchestration/runner/index.ts";

test("a job saved mid-stage resumes with failedStages unchanged and lands", async () => {
  const { runner, state, tracker, fakeStage } = fixture();
  tracker.issues = async () => [issue(1)];
  state.jobs[1] = {
    number: 1,
    branch: "toddler/issue-1",
    baseBranch: "main",
    baseSha: "base",
    status: "implementation",
    reviewRounds: 0,
    failedStages: 0,
    mergeFixRounds: 0,
  };
  const roles: string[] = [];
  fakeStage.impl = async (_job, _provider, role) => {
    roles.push(role);
    return {
      stdout: role === "review" ? report() : "done",
      sha: "reviewed",
      verification: "ok",
    };
  };
  const outcome = await runner.run("main");
  assert.deepEqual(roles, ["implementation", "review"]);
  assert.equal(state.jobs[1].status, "approved");
  assert.equal(state.jobs[1].failedStages, 0);
  assert.deepEqual(outcome.attention, []);
});

// A worktree on toddler/local-1 where a host merge (or rebase) of main stopped on a conflict.
const halfDone = (kind: "merge" | "rebase") => {
  const repo = landingRepo();
  const { root, git } = repo;
  git("checkout", "-q", "-b", "side", "main");
  repo.commit("side", "clash", "side");
  repo.commit("main", "clash", "main");
  git("checkout", "-q", "main");
  git("checkout", "-q", "toddler/local-1");
  repo.commit("toddler/local-1", "clash", "work");
  git("checkout", "-q", "main");
  const worktree = join(repo.top, "wt");
  git("worktree", "add", "-q", worktree, "toddler/local-1");
  const inWorktree = (...args: string[]) =>
    spawnSync("git", args, { cwd: worktree, encoding: "utf8" });
  inWorktree("config", "user.email", "t@example.com");
  inWorktree("config", "user.name", "t");
  const base = git("rev-parse", "main");
  if (kind === "merge") {
    inWorktree("merge", "--no-ff", "--no-commit", base);
    // A partial resolution that only an abort throws away.
    writeFileSync(join(worktree, "partial"), "half");
    inWorktree("add", "partial");
  } else inWorktree("rebase", base);
  return { repo, root, worktree, base, inWorktree };
};

for (const kind of ["merge", "rebase"] as const)
  test(`a half-done ${kind} in a real worktree is aborted and the step redone; the run does not end`, async () => {
    const { repo, worktree, base, inWorktree } = halfDone(kind);
    const gitDir = inWorktree("rev-parse", "--absolute-git-dir").stdout.trim();
    const marker =
      kind === "merge"
        ? join(gitDir, "MERGE_HEAD")
        : join(gitDir, "rebase-merge");
    assert.ok(existsSync(marker), "setup");
    const { runner, state, stage, tracker } = fixture(
      { issues: "files" },
      {
        root: repo.root,
        git: () => command,
        sandcastle: {
          codex: (model: string) => ({
            model,
            buildPrintCommand: () => ({ command: "cli", stdin: "" }),
          }),
          claudeCode: (model: string) => ({
            model,
            buildPrintCommand: () => ({ command: "cli", stdin: "" }),
          }),
          createSandbox: async () => ({
            worktreePath: worktree,
            close: async () => ({}),
            exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
            run: async ({ name }: { name: string }) => {
              if (name.endsWith("review")) return { stdout: report() };
              // The host redid the merge: it is in progress again, not the old one.
              sawMerge =
                inWorktree(
                  "rev-parse",
                  "-q",
                  "--verify",
                  "MERGE_HEAD",
                ).stdout.trim().length > 0;
              leftover = existsSync(join(worktree, "partial"));
              writeFileSync(join(worktree, "clash"), "resolved");
              inWorktree("add", ".");
              inWorktree("commit", "-qm", "resolve");
              return { stdout: "done" };
            },
          }),
        },
      },
    );
    tracker.issues = async () => [issue(1)];
    const first = repo.git("rev-parse", "toddler/local-1~1");
    state.jobs[1] = {
      number: 1,
      branch: "toddler/local-1",
      baseBranch: "main",
      baseSha: first,
      status: "implementation",
      reviewRounds: 1,
      failedStages: 0,
      mergeFixRounds: 1,
      reviewedSha: repo.reviewed,
      mergeFix: { trigger: "conflict", base },
    } as Job;
    let sawMerge = false;
    let leftover = kind === "merge";
    const outcome = await runner.run("main");
    assert.equal(
      outcome.stop.kind === "host-error",
      false,
      JSON.stringify(outcome.stop),
    );
    assert.ok(sawMerge, "the merge was redone before the agent ran");
    assert.equal(leftover, false, "the partial resolution was discarded");
    assert.equal(state.jobs[1].attention, undefined);
    assert.equal(state.jobs[1].status, "approved");
    assert.equal(
      inWorktree("rev-parse", "-q", "--verify", "REBASE_HEAD").status,
      1,
    );
  });
