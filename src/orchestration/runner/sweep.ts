// Owns the startup sweep of leftover toddler worktrees and branches, the worktree lookups and the cleaning of landed issues. Leaves when they run and the run loop to index.ts.
import { lstatSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Issue } from "../../domain/issues/index.ts";
import type { Provider } from "../../domain/config/index.ts";
import type { Job, State } from "../../domain/jobs/index.ts";
import type { Command } from "../../infrastructure/utils/index.ts";
import type { Tracker } from "../../adapters/tracker/index.ts";
import { forgeFacts, type ForgeKind } from "../../adapters/forge/index.ts";

// Live views of what the sweep uses, so a collaborator replaced on the Runner (a test double) is the one used.
export interface SweepDeps {
  root: string;
  config: { remote: string; forge: ForgeKind; landing: string };
  gitCommand: Command;
  tracker: Tracker;
  state: State;
  working: Map<number, { issue: Issue; provider: Provider }>;
  landingJobs: Set<number>;
  // When this runner started, by its clock. A scratch sandbox's branch carries its creation time, so one created
  // earlier belongs to a process that died before discarding it (a kill -9 during a scoring or planning call).
  startedAt: number;
  // Whether a finder session is running: its worktree is in use.
  finderBusy: boolean;
  sweepPending: boolean;
  sweeping?: Promise<void>;
  guarded<T>(key: string, call: () => Promise<T>): Promise<T | undefined>;
  persist(job: Job, changes: Partial<Job>): void;
}

// A cleanup step never stops an issue or the run: a failure is logged.
export async function bestEffort(what: string, step: () => Promise<unknown>) {
  try {
    await step();
  } catch (error) {
    console.error(`[cleanup] could not ${what}: ${(error as Error).message}`);
  }
}
function parseWorktrees(listing: string): string[][] {
  return listing.split("\0\0").map((block) => block.split("\0"));
}
export async function worktreesOf(
  deps: SweepDeps,
  branch: string,
): Promise<string[]> {
  try {
    const listing = await deps.gitCommand(
      "git",
      ["worktree", "list", "--porcelain", "-z"],
      { cwd: deps.root },
    );
    const canonical = (path: string) => {
      try {
        return realpathSync(path);
      } catch {
        return resolve(path);
      }
    };
    const managed = canonical(join(deps.root, ".sandcastle", "worktrees"));
    const expected = resolve(
      join(deps.root, ".sandcastle", "worktrees", branch.replaceAll("/", "-")),
    );
    const temp = canonical(tmpdir());
    return parseWorktrees(listing)
      .filter((lines) => {
        const raw = resolve(lines[0]?.slice("worktree ".length) ?? "");
        const path = canonical(raw);
        try {
          if (lstatSync(raw).isSymbolicLink()) return false;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
        }
        const attached = lines.find((line) => line.startsWith("branch "));
        return (
          path !== temp &&
          !path.startsWith(temp + "/") &&
          path.startsWith(managed + "/") &&
          (attached
            ? attached === `branch refs/heads/${branch}`
            : lines.includes("detached") &&
              raw === expected &&
              path === expected)
        );
      })
      .map((lines) => lines[0].slice("worktree ".length));
  } catch {
    return [];
  }
}
export async function worktreeOf(
  deps: SweepDeps,
  branch: string,
): Promise<string | undefined> {
  return (await worktreesOf(deps, branch))[0];
}
// Only toddler's named branches are eligible; unknown worktrees and the checkout are left alone.
export async function sweep(deps: SweepDeps, issues?: Issue[]): Promise<void> {
  if (deps.sweeping) return deps.sweeping;
  deps.sweeping = sweepOnce(deps, issues);
  try {
    await deps.sweeping;
  } finally {
    deps.sweeping = undefined;
  }
}
async function sweepOnce(deps: SweepDeps, issues?: Issue[]): Promise<void> {
  const git = (args: string[]) =>
    deps.gitCommand("git", args, { cwd: deps.root });
  let heads: string;
  try {
    heads = await git([
      "for-each-ref",
      "--format=%(refname)",
      "refs/heads/toddler/",
    ]);
  } catch (error) {
    console.error(
      `[cleanup] could not list branches: ${(error as Error).message}`,
    );
    return;
  }
  const names = heads
    .split("\n")
    .filter((name) => name.startsWith("refs/heads/"))
    .map((name) => name.slice("refs/heads/".length));
  const listing = await git(["worktree", "list", "--porcelain", "-z"]).catch(
    () => "",
  );
  for (const lines of parseWorktrees(listing)) {
    if (!lines.includes("detached")) continue;
    const name = lines[0].match(
      // One path segment only: a checkout under .sandcastle/worktrees/toddler-verify-N-… would otherwise match from its own path.
      /\/\.sandcastle\/worktrees\/(toddler-(?:verify-\d+-[^/]+|finder-\d+|(?:issue|local)-\d+))$/,
    )?.[1];
    if (
      name &&
      resolve(lines[0].slice("worktree ".length)) ===
        resolve(deps.root, ".sandcastle/worktrees", name)
    )
      names.push(name.replace("toddler-", "toddler/"));
  }
  let backlog: Set<number> | undefined;
  for (const phase of [0, 1]) {
    if (
      phase === 1 &&
      names.some((name) => /^toddler\/(?:issue|local)-\d+$/.test(name))
    ) {
      try {
        const read =
          issues ??
          (await deps.guarded("sweep backlog", () => deps.tracker.issues()));
        if (!read) throw new Error("backlog read is backing off");
        backlog = new Set(read.map((issue) => issue.number));
        deps.sweepPending = false;
      } catch (error) {
        deps.sweepPending = true;
        console.error(
          `[cleanup] could not read backlog: ${(error as Error).message}`,
        );
      }
    }
    for (const branch of new Set(names)) {
      const verify = /^toddler\/verify-(\d+)-/.exec(branch);
      const issue = /^toddler\/(?:issue|local)-(\d+)$/.exec(branch);
      const finder = /^toddler\/finder-\d+$/.test(branch);
      // Stage's throwaway sandboxes: toddler/init-<ms>-<8 hex>. This run's own are newer than startedAt and in use.
      const scratch = /^toddler\/init-(\d+)-[0-9a-f]{8}$/.exec(branch);
      const deadScratch = !!scratch && Number(scratch[1]) < deps.startedAt;
      const number = Number((verify ?? issue)?.[1]);
      const job = deps.state.jobs[number];
      if (
        verify || finder || scratch || job?.status === "landed"
          ? phase !== 0
          : phase !== 1
      )
        continue;
      if (
        (!verify && !issue && !finder && !deadScratch) ||
        (finder && deps.finderBusy) ||
        deps.working.has(number) ||
        deps.landingJobs.has(number)
      )
        continue;
      if (
        issue &&
        job?.status !== "landed" &&
        (!backlog || job?.attention || backlog.has(number))
      )
        continue;
      const worktrees = await worktreesOf(deps, branch);
      const checkedOut = parseWorktrees(listing).some((lines) =>
        lines.includes(`branch refs/heads/${branch}`),
      );
      if (
        checkedOut &&
        !worktrees.some((path) =>
          parseWorktrees(listing).some(
            (lines) =>
              lines[0] === `worktree ${path}` &&
              lines.includes(`branch refs/heads/${branch}`),
          ),
        )
      )
        continue;
      for (const worktree of worktrees)
        await bestEffort(`remove worktree ${worktree}`, () =>
          git(["worktree", "remove", "--force", worktree]),
        );
      await bestEffort(`delete branch ${branch}`, () =>
        git(["branch", "-D", branch]),
      );
    }
  }
  await bestEffort("prune worktrees", () => git(["worktree", "prune"]));
}
// Landed jobs are cleaned once, then flagged in state.json: worktrees, local and verify branches, the tracking ref, the merged remote branch, saved verify output.
export async function cleanLanded(deps: SweepDeps): Promise<void> {
  for (const job of Object.values(deps.state.jobs)) {
    if (job.status !== "landed" || job.cleaned) continue;
    const git = (args: string[]) =>
      deps.gitCommand("git", args, { cwd: deps.root });
    const verifyPrefix = `toddler/verify-${job.number}-`;
    const heads = await git([
      "for-each-ref",
      "--format=%(refname)",
      "refs/heads/toddler/",
    ]).catch(() => "");
    const branches = [
      job.branch,
      ...heads
        .split("\n")
        .filter((name) => name.startsWith(`refs/heads/${verifyPrefix}`))
        .map((name) => name.slice("refs/heads/".length)),
    ];
    for (const branch of branches) {
      const worktrees = await worktreesOf(deps, branch);
      for (const worktree of worktrees)
        await bestEffort(`remove worktree ${worktree}`, () =>
          git(["worktree", "remove", "--force", worktree]),
        );
      await bestEffort(`delete branch ${branch}`, () =>
        git(["branch", "-D", branch]),
      );
    }
    const { remote } = deps.config;
    await bestEffort(`delete tracking ref ${remote}/${job.branch}`, () =>
      git(["update-ref", "-d", `refs/remotes/${remote}/${job.branch}`]),
    );
    // Landing by push never published the issue branch: one of that name on the remote is someone else's.
    if (!forgeFacts[deps.config.forge].local && (!job.landedByPush || job.pr))
      await bestEffort(`delete remote branch ${job.branch}`, () =>
        git(["push", remote, "--delete", job.branch]).catch((error) => {
          // Already gone is success.
          if (
            !/remote ref does not exist|unable to delete .*does not exist/i.test(
              String((error as Error).message),
            )
          )
            throw error;
        }),
      );
    deps.persist(job, {
      cleaned: true,
      verification: undefined,
      ...(job.mergeFix && {
        mergeFix: { ...job.mergeFix, output: undefined },
      }),
    });
  }
}
