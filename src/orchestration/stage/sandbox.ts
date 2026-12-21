// Owns the sandbox work of a stage: creating and tearing down a sandbox, commands run in it, host git, removing a worktree, abandoning unfinished git steps, bringing a branch onto its base; leaves when to do them to index.ts.
import { createWriteStream, existsSync, mkdirSync } from "node:fs";
import type { WriteStream } from "node:fs";
import { rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { Config } from "../../domain/config/index.ts";
import { fence, logTail, prompt } from "../../infrastructure/utils/index.ts";
import type { Command } from "../../infrastructure/utils/index.ts";
import type { Clock } from "../scheduler/index.ts";
import { CommandTimedOut, StageFailure, WorktreeBroken } from "./errors.ts";
import { HostError } from "../../infrastructure/utils/index.ts";
import { pastWorktreeAdds } from "../../infrastructure/utils/index.ts";
import { stripSignalListeners } from "../../infrastructure/sandbox/index.ts";
import type { sweepSandbox } from "../../infrastructure/sandbox/index.ts";
import type { SandboxProvider, SandcastleApi } from "./index.ts";

// What these helpers use of a Stage.
export interface SandboxHost {
  config: Pick<Config, "commandTimeoutMinutes">;
  root: string;
  gitCommand: Command;
  clock: Clock;
  sandcastle: SandcastleApi;
  sandboxProvider: SandboxProvider;
  sweep: typeof sweepSandbox;
}

// "1 h", "90 min": how a limit reads in a note.
export const span = (minutes: number) =>
  minutes % 60 === 0 ? `${minutes / 60} h` : `${minutes} min`;
// Past this much output a sandbox command is stopped; toddler never holds more than the tail of it.
const OUTPUT_CAP = 50 * 1024 * 1024;
const TAIL_LINES = 200;
const TAIL_LINE_CHARS = 16 * 1024;
export type Sandbox = Awaited<ReturnType<SandcastleApi["createSandbox"]>>;
export type ExecResult = Awaited<ReturnType<Sandbox["exec"]>>;

export const joined = (stdout: string, stderr: string) =>
  stdout && !stdout.endsWith("\n") ? `${stdout}\n${stderr}` : stdout + stderr;

// Host git: a failure ends the run, except the exit 1 of merge-base; in an issue's worktree it means the agent broke it.
export async function git(
  host: SandboxHost,
  args: string[],
  cwd: string,
): Promise<string> {
  try {
    return await host.gitCommand("git", args, { cwd });
  } catch (error) {
    if (
      (error as NodeJS.ErrnoException)?.code === "ENOSPC" ||
      /ENOSPC|no space left on device/i.test(String((error as Error)?.message))
    )
      throw error;
    if ((error as { code?: unknown }).code === 1 && args[0] === "merge-base")
      throw error;
    if (cwd !== host.root)
      throw new WorktreeBroken((error as Error).message, cwd);
    throw new HostError((error as Error).message);
  }
}
// Gone from disk and from git's list; the next stage creates it again from the branch.
export async function removeWorktree(
  host: SandboxHost,
  path: string,
): Promise<void> {
  await git(host, ["worktree", "remove", "--force", path], host.root).catch(
    () => rm(path, { recursive: true, force: true }),
  );
  await git(host, ["worktree", "prune"], host.root);
}
// Toddler's own limit and abort on a sandbox command, since sandcastle's exec takes neither. After either, the caller closes the sandbox, which kills the command.
export async function exec(
  host: SandboxHost,
  sandbox: Sandbox,
  command: string,
  signal: AbortSignal,
  options: { stdin?: string; log?: string } = {},
): Promise<ExecResult> {
  signal.throwIfAborted();
  const done = new AbortController();
  const hung = Symbol();
  // sandcastle keeps only a bounded tail of a streamed command's output; the rest goes to the log, up to the cap.
  let size = 0;
  let out: WriteStream | undefined;
  const tail: string[] = [];
  let flooded!: () => void;
  const flood = new Promise<symbol>((resolve) => {
    flooded = () => resolve(over);
  });
  const over = Symbol();
  const onLine = (line: string) => {
    if (size > OUTPUT_CAP) return;
    size += Buffer.byteLength(line) + 1;
    if (options.log) {
      if (!out) {
        // The log is best effort: failing to write it never fails the command.
        try {
          mkdirSync(dirname(options.log), { recursive: true });
        } catch {}
        out = createWriteStream(options.log, { flags: "a" });
        out.on("error", () => {});
      }
      out.write(`${line}\n`);
    }
    tail.push(line.slice(-TAIL_LINE_CHARS));
    if (tail.length > TAIL_LINES) tail.shift();
    if (size > OUTPUT_CAP) flooded();
  };
  // sandcastle streams only stdout lines to onLine, so fold stderr into stdout.
  const running = sandbox.exec(`exec 2>&1; ${command}`, {
    stdin: options.stdin,
    onLine,
  });
  running.catch(() => {});
  const timer = host.clock
    .wait(host.config.commandTimeoutMinutes * 60_000, done.signal)
    .then(() => hung);
  const aborted = new Promise<never>((_, reject) =>
    signal.addEventListener("abort", () => reject(signal.reason), {
      once: true,
      signal: done.signal,
    }),
  );
  aborted.catch(() => {});
  try {
    const result = await Promise.race([running, timer, aborted, flood]);
    if (result === over)
      throw new CommandTimedOut(
        command,
        `printed over ${OUTPUT_CAP / 1024 / 1024} MB`,
        tail.join("\n"),
      );
    if (result !== hung) return result as ExecResult;
    signal.throwIfAborted();
    throw new CommandTimedOut(
      command,
      `ran past ${span(host.config.commandTimeoutMinutes)}`,
    );
  } finally {
    done.abort();
    // The log is whole once exec returns: wait for the stream to flush (a write error closes it too).
    if (out && !out.closed) {
      const closed = new Promise<void>((resolve) =>
        out!.once("close", () => resolve()),
      );
      out.end();
      await closed;
    }
  }
}
// exec for the commands an implementer can break: a timeout goes back to it with a note.
export async function check(
  host: SandboxHost,
  sandbox: Sandbox,
  command: string,
  signal: AbortSignal,
  what: string,
  log: string,
): Promise<ExecResult> {
  try {
    return await exec(host, sandbox, command, signal, { log });
  } catch (error) {
    if (!(error instanceof CommandTimedOut)) throw error;
    throw new StageFailure(
      `${what} failed: ${command} (${error.reason})`,
      log,
      undefined,
      true,
      error.tail
        ? prompt("shared-retry-notes#command-printed", {
            what,
            reason: error.reason,
            command,
            tail: fence(logTail(error.tail)),
          })
        : prompt("shared-retry-notes#command-slow", {
            what,
            reason: error.reason,
            command,
          }),
    );
  }
}
// A merge, rebase or cherry-pick a dead run left half-done; best effort, the step is redone after.
export async function abortUnfinished(
  host: SandboxHost,
  cwd: string,
): Promise<void> {
  const ok = (args: string[]) =>
    host.gitCommand("git", args, { cwd }).then(
      () => true,
      () => false,
    );
  const steps: [string, string[]][] = [];
  if (await ok(["rev-parse", "-q", "--verify", "MERGE_HEAD"]))
    steps.push(["merge", ["merge", "--abort"]]);
  if (await ok(["rev-parse", "-q", "--verify", "CHERRY_PICK_HEAD"]))
    steps.push(["cherry-pick", ["cherry-pick", "--abort"]]);
  for (const dir of ["rebase-merge", "rebase-apply"]) {
    const path = await host
      .gitCommand("git", ["rev-parse", "--git-path", dir], { cwd })
      .catch(() => "");
    if (path && existsSync(resolve(cwd, path.trim())))
      steps.push(["rebase", ["rebase", "--abort"]]);
  }
  for (const [name, args] of steps) {
    console.log(`[stage] aborting ${name} left in progress by a dead run`);
    await ok(args);
  }
}
// A branch an earlier run left behind can predate the base a new job pinned: state.json is per checkout but branches are
// shared by every worktree of the repository, and Sandcastle checks out an existing branch as it is. The checks after the
// agent need the base in the branch, so it is put there before the agent spends a stage: rebased when its own commits
// replay cleanly (a fast-forward when it has none), otherwise started over from the base.
export async function ontoBase(
  host: SandboxHost,
  cwd: string,
  job: { number: number; branch: string; baseSha: string },
): Promise<void> {
  const head = await git(host, ["rev-parse", "HEAD"], cwd);
  const holds = await git(
    host,
    ["merge-base", "--is-ancestor", job.baseSha, head],
    cwd,
  ).then(
    () => true,
    (error) => {
      if ((error as { code?: unknown }).code !== 1) throw error;
      return false;
    },
  );
  if (holds) return;
  // No hooks: they would run code from the branch on the host. A user's rebase.updateRefs would also move any other
  // branch pointing into the rebased commits, such as a copy someone kept. --autostash keeps uncommitted files a dead run left.
  const rebased = await host
    .gitCommand(
      "git",
      [
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "rebase.updateRefs=false",
        "rebase",
        "--no-verify",
        "--autostash",
        job.baseSha,
      ],
      { cwd },
    )
    .then(
      () => true,
      (error) => {
        // 1 is a conflict; anything else leaves the worktree in a state only a rebuild from the branch clears.
        if ((error as { code?: unknown }).code !== 1)
          throw new WorktreeBroken((error as Error).message, cwd);
        return false;
      },
    );
  if (rebased) {
    console.log(
      `[issue #${job.number}] ${job.branch} predated base ${job.baseSha}: rebased onto it`,
    );
    return;
  }
  // A rebase that refused to start (an untracked file in the way) has nothing to abort; one left half-done detaches HEAD.
  await host
    .gitCommand(
      "git",
      ["-c", "core.hooksPath=/dev/null", "rebase", "--abort"],
      { cwd },
    )
    .catch(() => {});
  if ((await git(host, ["branch", "--show-current"], cwd)) !== job.branch)
    throw new WorktreeBroken(
      `Could not abort the rebase of ${job.branch} onto ${job.baseSha}`,
      cwd,
    );
  // --keep, not --hard: it refuses rather than overwrite an uncommitted file the base changes.
  try {
    await host.gitCommand("git", ["reset", "--keep", job.baseSha], { cwd });
  } catch (error) {
    throw new StageFailure(
      `${job.branch} predates base ${job.baseSha}, does not rebase onto it, and uncommitted files keep it from starting over: ${(error as Error).message}`,
    );
  }
  console.log(
    `[issue #${job.number}] ${job.branch} predated base ${job.baseSha} and did not rebase onto it: started over from the base; its earlier head was ${head}`,
  );
}
// A sandbox on `branch`, a new worktree at `baseBranch`. Issues start together, so sandcastle's worktree add can meet another still half added.
export async function createSandbox(
  host: SandboxHost,
  branch: string,
  baseBranch: string,
): Promise<Sandbox> {
  const sandbox = await pastWorktreeAdds(
    `creating the sandbox for ${branch}`,
    () =>
      host.sandcastle.createSandbox({
        cwd: host.root,
        branch,
        baseBranch,
        sandbox: host.sandboxProvider,
      }),
    (ms) => host.clock.wait(ms),
  );
  stripSignalListeners();
  return sandbox;
}
// Sweeps what the sandbox left running, then closes it. A broken worktree is removed by the caller, so closing it may fail.
export async function closeSandbox(
  host: SandboxHost,
  sandbox: Sandbox,
  jobNumber: number,
  broken = false,
): Promise<{ preservedWorktreePath?: string }> {
  await host.sweep(sandbox, jobNumber);
  return broken
    ? await sandbox
        .close()
        .catch(() => ({}) as { preservedWorktreePath?: string })
    : await sandbox.close();
}
// Closes a throwaway sandbox and removes its branch. Best effort, clean or dirty: a worktree sandcastle preserved is removed too, then the branch.
// When nothing was left uncommitted, close() already removed the worktree.
export async function discardSandbox(
  host: SandboxHost,
  sandbox: Sandbox,
  jobNumber: number,
  branch: string,
  what: string,
): Promise<void> {
  const closed = await closeSandbox(host, sandbox, jobNumber);
  const path = closed?.preservedWorktreePath;
  for (const step of [
    ...(path
      ? [() => git(host, ["worktree", "remove", "--force", path], host.root)]
      : []),
    () => git(host, ["branch", "-D", branch], host.root),
  ])
    await step().catch((error) =>
      console.error(`[cleanup] ${what} ${branch}: ${(error as Error).message}`),
    );
}
