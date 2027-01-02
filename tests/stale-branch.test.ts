// The bug: a fresh run pinned each new job to the current base but reused the issue branch an earlier run had left,
// cut from an older base. The stage ran in full, then the check that the branch holds the base stopped the issue as
// needing attention. A branch left behind is rebased onto the base before the agent runs, or started over from it.
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixture, issue, report } from "./runner-fixture.ts";
import { landingRepo, type LandingRepo } from "./landing-repo.ts";
import { command } from "../src/infrastructure/utils/index.ts";
import { withConsole } from "./capture-console.ts";

// What the agent found when its implementation stage started.
interface Seen {
  head: string;
  holdsBase: boolean;
  files: Record<string, string | undefined>;
}

// Issue 1 on a fresh state: no job, so the run pins today's main, while toddler/local-1 is whatever the repo holds.
async function freshRun(repo: LandingRepo, read: string[]) {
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
        // As Sandcastle does: an existing branch is checked out as it is, and a worktree already there is reused.
        createSandbox: async ({
          branch,
          baseBranch,
        }: {
          branch: string;
          baseBranch: string;
        }) => {
          const worktree = join(repo.top, branch.replaceAll("/", "-"));
          if (!existsSync(worktree)) {
            // A branch Sandcastle has not seen is cut from the base it is given, as a throwaway sandbox's is.
            const known =
              spawnSync(
                "git",
                ["rev-parse", "-q", "--verify", `refs/heads/${branch}`],
                { cwd: repo.root },
              ).status === 0;
            if (known) repo.git("worktree", "add", "-q", worktree, branch);
            else
              repo.git(
                "worktree",
                "add",
                "-q",
                "-b",
                branch,
                worktree,
                baseBranch,
              );
          }
          const inWorktree = (...args: string[]) =>
            spawnSync("git", args, { cwd: worktree, encoding: "utf8" });
          return {
            worktreePath: worktree,
            close: async () => ({}),
            exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
            run: async ({ name }: { name: string }) => {
              agents++;
              if (name.endsWith("review")) return { stdout: report() };
              const head = inWorktree("rev-parse", "HEAD").stdout.trim();
              const base = repo.git("rev-parse", "main");
              seen.push({
                head,
                holdsBase:
                  inWorktree("merge-base", "--is-ancestor", base, head)
                    .status === 0,
                files: Object.fromEntries(
                  read.map((file) => {
                    const path = join(worktree, file);
                    return [
                      file,
                      existsSync(path) ? readFileSync(path, "utf8") : undefined,
                    ];
                  }),
                ),
              });
              writeFileSync(join(worktree, "implemented"), "done");
              inWorktree("add", ".");
              inWorktree("commit", "-qm", "implement");
              return { stdout: "done" };
            },
          };
        },
      },
    },
  );
  tracker.issues = async () => [issue(1)];
  const seen: Seen[] = [];
  let agents = 0;
  const { lines } = await withConsole("log", () => runner.run("main"));
  return { job: state.jobs[1], seen, agents, lines };
}
// main moves on after the earlier run cut toddler/local-1, and the move is pushed, so the run's base is the new head.
const moveMain = (repo: LandingRepo, file: string, text = file) => {
  repo.commit("main", file, text);
  repo.git("push", "-q", "origin", "main");
  return repo.git("rev-parse", "main");
};

// The repo and the worktrees inside it go when the test ends.
const repoFor = (t: TestContext) => {
  const repo = landingRepo();
  t.after(() => rmSync(repo.top, { recursive: true, force: true }));
  return repo;
};

test("a branch left by an earlier run with no commits of its own starts from today's base", async (t) => {
  const repo = repoFor(t);
  repo.git("branch", "-f", "toddler/local-1", "main");
  const base = moveMain(repo, "other");
  const { job, seen } = await freshRun(repo, []);
  assert.equal(job.attention, undefined, job.attention?.detail);
  assert.equal(job.status, "approved");
  assert.equal(seen[0].head, base);
});

test("a branch left by an earlier run whose commits replay cleanly is rebased onto today's base, its work kept", async (t) => {
  const repo = repoFor(t);
  const base = moveMain(repo, "other");
  const { job, seen } = await freshRun(repo, ["work", "other"]);
  assert.equal(job.attention, undefined, job.attention?.detail);
  assert.equal(job.status, "approved");
  assert.equal(seen[0].holdsBase, true);
  assert.deepEqual(seen[0].files, { work: "work", other: "other" });
  assert.equal(
    repo.git("rev-list", "--count", `${base}..${seen[0].head}`),
    "1",
  );
});

test("a branch left by an earlier run whose commits clash with today's base starts over from it, and the log names its earlier head", async (t) => {
  const repo = repoFor(t);
  const earlier = repo.commit("toddler/local-1", "clash", "earlier work");
  const base = moveMain(repo, "clash", "main");
  const { job, seen, lines } = await freshRun(repo, ["clash", "work"]);
  assert.equal(job.attention, undefined, job.attention?.detail);
  assert.equal(job.status, "approved");
  assert.equal(seen[0].head, base);
  assert.deepEqual(seen[0].files, { clash: "main", work: undefined });
  assert.ok(
    lines.some(
      (line) => line.startsWith("[issue #1]") && line.includes(earlier),
    ),
    lines.join("\n"),
  );
});

test("uncommitted files in a kept worktree survive the rebase onto today's base", async (t) => {
  const repo = repoFor(t);
  const base = moveMain(repo, "other");
  const worktree = join(repo.top, "toddler-local-1");
  repo.git("worktree", "add", "-q", worktree, "toddler/local-1");
  writeFileSync(join(worktree, "work"), "unsaved edit");
  writeFileSync(join(worktree, "draft"), "unsaved file");
  const { job, seen } = await freshRun(repo, ["work", "draft", "other"]);
  assert.equal(job.attention, undefined, job.attention?.detail);
  assert.equal(seen[0].holdsBase, true);
  assert.deepEqual(seen[0].files, {
    work: "unsaved edit",
    draft: "unsaved file",
    other: "other",
  });
  assert.equal(
    repo.git("rev-list", "--count", `${base}..${seen[0].head}`),
    "1",
  );
});

// An edited file the base also changes stops the start over; an untracked file the base adds stops the rebase before it begins.
for (const [what, branchCommit, file] of [
  ["an edited file the base changes", true, "clash"],
  ["an untracked file the base adds", false, "incoming"],
] as const)
  test(`a kept branch that cannot move onto today's base without losing ${what} stops before any agent runs, the file intact`, async (t) => {
    const repo = repoFor(t);
    if (branchCommit) repo.commit("toddler/local-1", file, "earlier work");
    moveMain(repo, file, "main");
    const worktree = join(repo.top, "toddler-local-1");
    repo.git("worktree", "add", "-q", worktree, "toddler/local-1");
    writeFileSync(join(worktree, file), "unsaved");
    const { job, agents } = await freshRun(repo, []);
    assert.equal(agents, 0);
    assert.equal(job.attention?.reason, "stage-failed");
    assert.match(
      job.attention!.detail,
      /uncommitted files keep it from starting over/,
    );
    assert.equal(readFileSync(join(worktree, file), "utf8"), "unsaved");
  });
