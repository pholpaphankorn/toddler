// Owns finding and cleaning leftover worktrees, sandbox roots and temp directories. Leaves when cleanup runs to other files.
import { execFile } from "node:child_process";
import { lstatSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { promisify } from "node:util";
import { isSandboxRoot } from "./sandbox.ts";
import { procCwdUnder } from "./sandbox/index.ts";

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

// A folder's own modified time only changes when entries are added or removed at its top, so the age is that of the newest thing anywhere inside it. Stops at the first entry newer than the limit.
function ageOf(path: string, now: number, maxAge: number): number {
  let newest = 0;
  const walk = (p: string): boolean => {
    let st;
    try {
      st = lstatSync(p);
    } catch {
      return false;
    }
    newest = Math.max(newest, st.mtimeMs);
    if (now - newest <= maxAge) return true;
    if (!st.isDirectory()) return false;
    let names: string[];
    try {
      names = readdirSync(p);
    } catch {
      return false;
    }
    return names.some((n) => walk(join(p, n)));
  };
  walk(path);
  return now - newest;
}

const defaultDirty = async (l: Leftover) =>
  (
    await run("git", ["status", "--porcelain"], { cwd: l.path })
  ).stdout.trim() !== "";

async function defaultRemove(l: Leftover) {
  if (l.root && l.kind !== "sandbox-root") {
    await run("git", ["worktree", "remove", "--force", l.path], {
      cwd: l.root,
    }).catch(() => {});
    rmSync(l.path, { recursive: true, force: true });
    await run("git", ["worktree", "prune"], { cwd: l.root }).catch(() => {});
    if (l.branch)
      await run("git", ["branch", "-D", l.branch], { cwd: l.root }).catch(
        () => {},
      );
  } else rmSync(l.path, { recursive: true, force: true });
}

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};

// The four kinds of leftover: toddler's worktrees under .sandcastle/worktrees (verify ones with their branch), host merge worktrees and seatbelt sandbox roots in the temp folder.
export async function findLeftovers(
  root: string,
  tmp: string = tmpdir(),
): Promise<Leftover[]> {
  const found: Leftover[] = [];
  const seen = new Set<string>();
  const managed = real(join(root, ".sandcastle", "worktrees"));
  const temp = real(tmp);
  const listing = await run("git", ["worktree", "list", "--porcelain", "-z"], {
    cwd: root,
  }).then(
    (r) => r.stdout,
    () => "",
  );
  for (const block of listing.split("\0\0")) {
    const lines = block.split("\0");
    const path = lines[0]?.startsWith("worktree ")
      ? lines[0].slice("worktree ".length)
      : "";
    if (!path) continue;
    const at = real(path);
    const name = basename(at);
    if (at.startsWith(managed + "/")) {
      if (
        !/^toddler-(?:verify-\d+-.+|finder-\d+|(?:issue|local)-\d+)$/.test(name)
      )
        continue;
      if (name.startsWith("toddler-verify-")) {
        const attached = lines
          .find((l) => l.startsWith("branch refs/heads/"))
          ?.slice("branch refs/heads/".length);
        found.push({
          kind: "verify-worktree",
          path: at,
          root,
          branch: attached ?? name.replace("toddler-", "toddler/"),
        });
      } else found.push({ kind: "preserved-worktree", path: at, root });
      seen.add(at);
    } else if (at.startsWith(temp + "/") && name.startsWith("toddler-merge-")) {
      found.push({ kind: "host-temp-worktree", path: at, root });
      seen.add(at);
    }
  }
  let names: string[] = [];
  try {
    names = readdirSync(temp);
  } catch {}
  for (const name of names) {
    const at = join(temp, name);
    if (seen.has(at)) continue;
    if (isSandboxRoot(name)) found.push({ kind: "sandbox-root", path: at });
    else if (name.startsWith("toddler-merge-"))
      found.push({ kind: "host-temp-worktree", path: at, root });
  }
  return found;
}

// The working directories of this user's live processes, in any project.
export async function liveCwds(): Promise<string[]> {
  const out = await run(
    "lsof",
    ["-w", "-a", "-d", "cwd", "-u", String(process.getuid!()), "-Fn"],
    { maxBuffer: 16 * 1024 * 1024 },
  ).then(
    (r) => r.stdout,
    // lsof exits 1 when some entries could not be read; keep what it found.
    (e: { stdout?: string }) => e.stdout ?? "",
  );
  return out
    .split("\n")
    .filter((l) => l.startsWith("n"))
    .map((l) => real(l.slice(1)));
}

// Held when a live process (an agent or git command of any run on this machine) has its working directory inside the leftover, or when own() says this run is using it.
export function heldBy(
  cwds: string[],
  own: (l: Leftover) => boolean = () => false,
): (l: Leftover) => boolean {
  return (l) => {
    const at = real(l.path);
    if (own(l) || cwds.some((c) => c === at || c.startsWith(at + "/")))
      return true;
    // Under Bubblewrap a process's cwd is /tmp or /home/agent, never the host
    // path, so compare the directories themselves.
    return (
      process.platform === "linux" &&
      isSandboxRoot(basename(l.path)) &&
      procCwdUnder([at, join(at, "home"), join(at, "tmp")]).length > 0
    );
  };
}

// Removes leftovers older than seven days that no live run holds. A preserved worktree with uncommitted edits is kept and reported.
export async function cleanLeftovers(
  candidates: Leftover[],
  deps: CleanupDeps,
): Promise<CleanupReport> {
  const now = deps.now ?? Date.now();
  const maxAge = deps.maxAgeMs ?? WEEK_MS;
  const ageMs = deps.ageMs ?? ((p, n) => ageOf(p, n, maxAge));
  const report: CleanupReport = { removed: [], needsDecision: [] };
  for (const l of candidates) {
    try {
      if (ageMs(l.path, now) <= maxAge) continue;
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
