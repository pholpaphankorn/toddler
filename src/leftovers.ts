import { execFile } from "node:child_process";
import { rmSync, statSync } from "node:fs";
import { promisify } from "node:util";

const run = promisify(execFile);
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export type LeftoverKind =
  | "preserved-worktree"
  | "sandbox-root"
  | "host-temp-worktree"
  | "verify-worktree";

export interface Leftover {
  kind: LeftoverKind;
  path: string;
  /** The branch removed along with a verify worktree. */
  branch?: string;
  /** The repository to run git in. */
  root?: string;
}

// What the cleanup did: each removal and each kept-but-edited preserved worktree, for the night summary.
export interface CleanupReport {
  removed: Leftover[];
  needsDecision: Leftover[];
}

export interface CleanupDeps {
  now?: number;
  maxAgeMs?: number;
  /** True when a live run holds this leftover. */
  held: (leftover: Leftover) => boolean | Promise<boolean>;
  ageMs?: (path: string, now: number) => number;
  isDirty?: (leftover: Leftover) => Promise<boolean>;
  remove?: (leftover: Leftover) => Promise<void>;
}

const defaultAge = (path: string, now: number) => now - statSync(path).mtimeMs;

const defaultDirty = async (l: Leftover) =>
  (
    await run("git", ["status", "--porcelain"], { cwd: l.path })
  ).stdout.trim() !== "";

async function defaultRemove(l: Leftover) {
  if (l.root && l.kind !== "sandbox-root") {
    await run("git", ["worktree", "remove", "--force", l.path], {
      cwd: l.root,
    });
    if (l.branch) await run("git", ["branch", "-D", l.branch], { cwd: l.root });
  } else rmSync(l.path, { recursive: true, force: true });
}

// Removes leftovers older than seven days that no live run holds. A preserved worktree with uncommitted edits is kept and reported.
export async function cleanLeftovers(
  candidates: Leftover[],
  deps: CleanupDeps,
): Promise<CleanupReport> {
  const now = deps.now ?? Date.now();
  const maxAge = deps.maxAgeMs ?? WEEK_MS;
  const report: CleanupReport = { removed: [], needsDecision: [] };
  for (const l of candidates) {
    try {
      if ((deps.ageMs ?? defaultAge)(l.path, now) <= maxAge) continue;
      if (await deps.held(l)) continue;
      if (
        l.kind === "preserved-worktree" &&
        (await (deps.isDirty ?? defaultDirty)(l))
      ) {
        report.needsDecision.push(l);
        continue;
      }
      await (deps.remove ?? defaultRemove)(l);
      report.removed.push(l);
    } catch (error) {
      console.error(`[cleanup] ${l.path}: ${(error as Error).message}`);
    }
  }
  return report;
}
