import type { ProviderAdapters } from "./providers/index.ts";
import { createWriteStream, existsSync, mkdirSync } from "node:fs";
import type { WriteStream } from "node:fs";
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type * as SandcastleModule from "@ai-hero/sandcastle";
import type { CreateSandboxOptions } from "@ai-hero/sandcastle";
import {
  modelList,
  type Config,
  type Provider,
  type Role,
} from "./config/index.ts";
import { stopAgent } from "./sandbox/agent.ts";
import { stripSignalListeners, sweepSandbox } from "./sandbox/sweep.ts";
import type { LimitSignal } from "./providers/adapter.ts";
import type { StreamLimit } from "./providers/shared.ts";
import { fence, logTail, verifyTail } from "./logtail.ts";
import type { Command } from "./process.ts";
import type { Clock } from "./scheduler.ts";
import { skillLinks } from "./skills.ts";
import type { Job } from "./jobs.ts";
import { HostError } from "./errors.ts";
import type { Timing } from "./timing.ts";

export type SandcastleApi = Pick<
  typeof SandcastleModule,
  "createSandbox" | "codex" | "claudeCode"
>;
export type SandboxProvider = CreateSandboxOptions["sandbox"];

// A reviewer that committed: its commits are dropped and the review runs again.
export const REVIEWER_MODIFIED = "Reviewer modified commits; approval rejected";
// Git failed inside an issue's worktree, so the agent broke its state: the worktree is rebuilt from the branch.
class WorktreeBroken extends Error {
  path: string;
  constructor(message: string, path: string) {
    super(message);
    this.path = path;
  }
}
// A host git failure: ends the run.
export { HostError };
// Anything else that goes wrong in a stage: pauses the issue, with the log.
export class StageFailure extends Error {
  log?: string;
  // Set when the provider refused the session for its own usage limit.
  limit?: LimitSignal;
  // Set when the agent's stream showed its login failing.
  login?: boolean;
  // Set when the agent run itself failed, such as a nonzero exit. Codex at its limit can exit 1 with no limit line, so only quota read afresh tells such an exit from a fault.
  agentFailed?: boolean;
  // Install, setup, idle timeout or agent error: the same stage may simply run again, within the failure budget.
  plain: boolean;
  // What the re-run of the stage is told: the agent's own mistake, not an infrastructure fault.
  note?: string;
  // Set when verify failed after a review: the reviewer's own output, kept so its report is not lost.
  reviewStdout?: string;
  // Tokens and context size, when the agent finished before the stage failed.
  usage?: Record<string, number>;
  constructor(
    message: string,
    log?: string,
    limit?: LimitSignal,
    plain = false,
    note?: string,
  ) {
    super(message);
    this.note = note;
    this.log = log;
    this.limit = limit;
    this.plain = plain;
    this.note = note;
  }
}

export interface StageResult {
  stdout: string;
  sha: string;
  verification: string;
  log: string;
  // What the provider reported of the agent's last model call; absent when it reports none.
  usage?: Record<string, number>;
}
export type StageJob = Pick<
  Job,
  | "number"
  | "branch"
  | "baseSha"
  | "mergeFix"
  | "reviewedSha"
  | "implementationSha"
>;
export interface StageRequest {
  job: StageJob;
  provider: Provider;
  // The reserved model; the role's first when absent.
  model?: string;
  role: Role;
  prompt: string;
  signal: AbortSignal;
  // First stage of a job a dead run left mid-stage: git operations it left half-done are aborted first.
  resumed?: boolean;
  // Where the verify after the stage is timed.
  timing?: Timing;
}
export type Verified = { passed: true } | { passed: false; output: string };
// What Runner and Landing need from a stage; tests give a fake.
export interface StageRunner {
  run(request: StageRequest): Promise<StageResult>;
  verify(
    job: { number: number },
    sha: string,
    signal?: AbortSignal,
    ready?: () => Promise<boolean>,
  ): Promise<Verified>;
}

export interface StageOptions {
  sandcastle: SandcastleApi;
  sandboxProvider: SandboxProvider;
  config: Config;
  root: string;
  git: Command;
  providers: ProviderAdapters;
  clock: Clock;
  sweep?: typeof sweepSandbox;
  // Told after each stage of a provider that reports quota in its stream; `limits` is empty when no event was readable.
  recordStream?: (
    provider: Provider,
    limits: StreamLimit[],
  ) => Promise<void> | undefined;
  completionGraceMs?: number;
}

// "1 h", "90 min": how a limit reads in a note.
export const span = (minutes: number) =>
  minutes % 60 === 0 ? `${minutes / 60} h` : `${minutes} min`;
// Past this much output a sandbox command is stopped; toddler never holds more than the tail of it.
const OUTPUT_CAP = 50 * 1024 * 1024;
const TAIL_LINES = 200;
const TAIL_LINE_CHARS = 16 * 1024;
// A sandbox command stopped for running past commandTimeoutMinutes or printing past OUTPUT_CAP; Stage turns it into a retry, a note, or a failed verify.
class CommandTimedOut extends Error {
  // "ran past 1 h" or "printed over 50 MB".
  reason: string;
  // What it printed last; empty for a timeout.
  tail: string;
  constructor(command: string, reason: string, tail = "") {
    super(`${command} ${reason}`);
    this.reason = reason;
    this.tail = tail;
  }
}
type Sandbox = Awaited<ReturnType<SandcastleApi["createSandbox"]>>;
type ExecResult = Awaited<ReturnType<Sandbox["exec"]>>;

const joined = (stdout: string, stderr: string) =>
  stdout && !stdout.endsWith("\n") ? `${stdout}\n${stderr}` : stdout + stderr;

// The token counts and context size the agent reported, under the names the timing history keeps.
function usageOf(result: unknown): Record<string, number> | undefined {
  const last = (
    result as {
      iterations?: {
        usage?: Record<string, number>;
        contextWindow?: { tokens: number; limit?: number };
      }[];
    }
  ).iterations?.at(-1);
  if (!last?.usage && !last?.contextWindow) return undefined;
  const { usage, contextWindow } = last;
  return {
    ...(usage && {
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cacheCreationInputTokens: usage.cacheCreationInputTokens,
      cacheReadInputTokens: usage.cacheReadInputTokens,
    }),
    ...(contextWindow && {
      contextTokens: contextWindow.tokens,
      ...(contextWindow.limit !== undefined && {
        contextLimit: contextWindow.limit,
      }),
    }),
  };
}

// Everything inside one sandbox: setup, the agent, the checks after it, verify, teardown.
class InstallTimedOut extends Error {
  timeout: CommandTimedOut;
  constructor(timeout: CommandTimedOut) {
    super(timeout.message);
    this.timeout = timeout;
  }
}
export const INIT_FIELDS = ["install", "format", "verify"] as const;
export type InitField = (typeof INIT_FIELDS)[number];
const proposePrompt = (fields: readonly InitField[]) =>
  `Read this codebase and propose shell commands for: ${fields.join(", ")}.
install installs dependencies from the committed lockfile in a fresh checkout (e.g. "npm ci"); format formats the code in place (e.g. "npm run format"); verify checks the project and exits 0 when it is healthy (e.g. "npm test").
Each command must be ONE line and run from the repository root. Leave out a field you cannot find a real command for. Do not modify files or commit.
End with exactly one block, for example:
<toddler-commands>{"install": "npm ci", "format": "npm run format", "verify": "npm test"}</toddler-commands>`;
export class Stage implements StageRunner {
  sandcastle: SandcastleApi;
  sandboxProvider: SandboxProvider;
  config: Config;
  root: string;
  gitCommand: Command;
  providers: ProviderAdapters;
  clock: Clock;
  sweep: typeof sweepSandbox;
  recordStream?: StageOptions["recordStream"];
  completionGraceMs: number;
  constructor(options: StageOptions) {
    this.sandcastle = options.sandcastle;
    this.sandboxProvider = options.sandboxProvider;
    this.config = options.config;
    this.root = options.root;
    this.gitCommand = options.git;
    this.providers = options.providers;
    this.clock = options.clock;
    this.sweep = options.sweep ?? sweepSandbox;
    this.recordStream = options.recordStream;
    this.completionGraceMs = options.completionGraceMs ?? 60_000;
  }
  // Host git: a failure ends the run, except the exit 1 of merge-base; in an issue's worktree it means the agent broke it.
  private async git(args: string[], cwd: string): Promise<string> {
    try {
      return await this.gitCommand("git", args, { cwd });
    } catch (error) {
      if (
        (error as NodeJS.ErrnoException)?.code === "ENOSPC" ||
        /ENOSPC|no space left on device/i.test(
          String((error as Error)?.message),
        )
      )
        throw error;
      if ((error as { code?: unknown }).code === 1 && args[0] === "merge-base")
        throw error;
      if (cwd !== this.root)
        throw new WorktreeBroken((error as Error).message, cwd);
      throw new HostError((error as Error).message);
    }
  }
  // Gone from disk and from git's list; the next stage creates it again from the branch.
  private async removeWorktree(path: string): Promise<void> {
    await this.git(["worktree", "remove", "--force", path], this.root).catch(
      () => rm(path, { recursive: true, force: true }),
    );
    await this.git(["worktree", "prune"], this.root);
  }
  // Toddler's own limit and abort on a sandbox command, since sandcastle's exec takes neither. After either, the caller closes the sandbox, which kills the command.
  private async exec(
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
    const timer = this.clock
      .wait(this.config.commandTimeoutMinutes * 60_000, done.signal)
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
        `ran past ${span(this.config.commandTimeoutMinutes)}`,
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
  private async check(
    sandbox: Sandbox,
    command: string,
    signal: AbortSignal,
    what: string,
    log: string,
  ): Promise<ExecResult> {
    try {
      return await this.exec(sandbox, command, signal, { log });
    } catch (error) {
      if (!(error instanceof CommandTimedOut)) throw error;
      throw new StageFailure(
        `${what} failed: ${command} (${error.reason})`,
        log,
        undefined,
        true,
        error.tail
          ? `${what} ${error.reason}: ${command}. Print less. The end of its output:\n${fence(logTail(error.tail))}`
          : `${what} ${error.reason}: ${command}. Make it finish faster.`,
      );
    }
  }
  async run(request: StageRequest): Promise<StageResult> {
    const seen: { log?: string; limit?: LimitSignal; login?: boolean } = {};
    const over = new AbortController();
    const done = new AbortController();
    void this.clock
      .wait(this.config.stageTimeoutMinutes * 60_000, done.signal)
      .then(() => done.signal.aborted || over.abort());
    try {
      return await this.runIn(
        { ...request, signal: AbortSignal.any([request.signal, over.signal]) },
        seen,
      );
    } catch (caught) {
      let error = caught;
      if (
        (error as NodeJS.ErrnoException)?.code === "ENOSPC" ||
        /ENOSPC|no space left on device/i.test(
          String((error as Error)?.message),
        )
      )
        throw error;
      if (error instanceof HostError) throw error;
      if (over.signal.aborted && !request.signal.aborted) {
        const limit = span(this.config.stageTimeoutMinutes);
        error = new StageFailure(
          `Stage ran past ${limit}`,
          seen.log,
          seen.limit,
          true,
          `Your last run was stopped after ${limit}. Finish in smaller steps: commit what works, and do less per run.`,
        );
      } else if (error instanceof CommandTimedOut)
        // Install or setup: the same stage may simply run again.
        error = new StageFailure(error.message, seen.log, undefined, true);
      const broken = error instanceof WorktreeBroken;
      if (error instanceof WorktreeBroken) {
        await this.removeWorktree(error.path);
        // Whatever a reviewer committed before breaking git stays off the branch.
        if (request.role === "review" && request.job.implementationSha)
          await this.git(
            ["branch", "-f", request.job.branch, request.job.implementationSha],
            this.root,
          );
      }
      const failure = new StageFailure(
        (error as Error).message,
        (error as StageFailure).log ?? seen.log,
        (error as StageFailure).limit ?? seen.limit,
        broken || (error as StageFailure).plain === true,
        (error as StageFailure).note,
      );
      failure.login = (error as StageFailure).login;
      failure.agentFailed = (error as StageFailure).agentFailed;
      failure.reviewStdout = (error as StageFailure).reviewStdout;
      throw failure;
    } finally {
      done.abort();
    }
  }
  // A merge, rebase or cherry-pick a dead run left half-done; best effort, the step is redone after.
  private async abortUnfinished(cwd: string): Promise<void> {
    const ok = (args: string[]) =>
      this.gitCommand("git", args, { cwd }).then(
        () => true,
        () => false,
      );
    const steps: [string, string[]][] = [];
    if (await ok(["rev-parse", "-q", "--verify", "MERGE_HEAD"]))
      steps.push(["merge", ["merge", "--abort"]]);
    if (await ok(["rev-parse", "-q", "--verify", "CHERRY_PICK_HEAD"]))
      steps.push(["cherry-pick", ["cherry-pick", "--abort"]]);
    for (const dir of ["rebase-merge", "rebase-apply"]) {
      const path = await this.gitCommand(
        "git",
        ["rev-parse", "--git-path", dir],
        { cwd },
      ).catch(() => "");
      if (path && existsSync(resolve(cwd, path.trim())))
        steps.push(["rebase", ["rebase", "--abort"]]);
    }
    for (const [name, args] of steps) {
      console.log(`[stage] aborting ${name} left in progress by a dead run`);
      await ok(args);
    }
  }
  private async runIn(
    {
      job,
      provider,
      model: reserved,
      role,
      prompt,
      signal,
      resumed,
      timing,
    }: StageRequest,
    seen: { log?: string; limit?: LimitSignal; login?: boolean },
  ): Promise<StageResult> {
    const { config, sandcastle } = this;
    const adapter = this.providers[provider];
    signal.throwIfAborted();
    const sandbox = await sandcastle.createSandbox({
      cwd: this.root,
      branch: job.branch,
      baseBranch: job.baseSha,
      sandbox: this.sandboxProvider,
    });
    stripSignalListeners();
    let broken = false;
    // What the provider reported once the agent finished, kept for a failure after it.
    let usage: Record<string, number> | undefined;
    try {
      signal.throwIfAborted();
      // The agent's log; install and setup output goes into it first.
      const log = join(
        this.root,
        ".sandcastle/logs",
        `issue-${job.number}-${provider}-${role}-${this.clock.now()}.log`,
      );
      seen.log = log;
      // Each stage gets a fresh worktree without ignored files such as node_modules, so install from the committed lockfile.
      if (
        config.install.trim() &&
        (await this.exec(sandbox, config.install, signal, { log })).exitCode
      )
        throw new StageFailure(
          `Sandbox install failed: ${config.install}`,
          undefined,
          undefined,
          true,
        );
      const model =
        reserved ?? modelList(config.roles[role].models[provider])[0];
      const effort = config.roles[role].efforts[provider];
      const built = await adapter.buildAgent({ sandcastle, model, effort });
      const { agent } = built;
      const setup = await this.exec(
        sandbox,
        `umask 077; ${skillLinks(config.roles[role].skills)}${built.setupCommand ? ` && ${built.setupCommand}` : ""}`,
        signal,
        { stdin: built.setupStdin, log },
      );
      if (setup.exitCode)
        throw new StageFailure(
          "Could not initialize isolated skills and login",
          undefined,
          undefined,
          true,
        );
      console.log(
        `[issue #${job.number}] ${role}: ${provider} (${model}${effort ? `, ${effort}` : ""})`,
      );
      const cwd = sandbox.worktreePath;
      // Before anything reads the branch: a half-done rebase leaves HEAD detached. A retry after a failed first stage is no longer flagged resumed, so a detached HEAD triggers it too.
      let current = await this.git(["branch", "--show-current"], cwd);
      if (resumed || current !== job.branch) {
        await this.abortUnfinished(cwd);
        current = await this.git(["branch", "--show-current"], cwd);
      }
      if (current !== job.branch) throw new Error("Unexpected worktree branch");
      // A merge fix round starts from the pushed head and the host's merge of the pinned base; a merge still in progress is kept, unless the job was resumed from an earlier run (dead or cleanly stopped), whose first stage aborts it.
      if (role === "implementation" && job.mergeFix) {
        const merging = await this.gitCommand(
          "git",
          ["rev-parse", "-q", "--verify", "MERGE_HEAD"],
          { cwd },
        ).then(
          () => true,
          () => false,
        );
        // Proven host commits only; a no-op once HEAD contains them.
        if (!merging && job.mergeFix.from)
          await this.gitCommand(
            "git",
            ["merge", "--ff-only", "-q", job.mergeFix.from],
            { cwd },
          );
        if (!merging && job.mergeFix.base)
          await this.gitCommand(
            "git",
            ["merge", "--no-ff", "--no-commit", job.mergeFix.base],
            { cwd },
          ).catch((error) => {
            // 1 = conflicts, left for the agent to resolve.
            if ((error as { code?: unknown }).code !== 1) throw error;
          });
      }
      const before = await this.git(["rev-parse", "HEAD"], cwd);
      let result;
      const completion = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      let output = "";
      let finalOutput = "";
      let finish!: (result: { stdout: string }) => void;
      const completed = new Promise<{ stdout: string }>((resolve) => {
        finish = resolve;
      });
      const observedAgent = {
        ...agent,
        parseStreamLine: (line: string) => {
          const parsed = agent.parseStreamLine(line);
          for (const part of parsed) {
            if (part.type !== "text" && part.type !== "result") continue;
            const text = part.type === "text" ? part.text : part.result;
            if (part.type === "text") output += text;
            else finalOutput = text;
            const found =
              role === "review"
                ? text.includes("</sandcastle-review>")
                : /(?:^|\n)SANDCASTLE_IMPLEMENTATION_COMPLETE(?:\r?\n|$)/.test(
                    text,
                  );
            if (found && !timer) {
              timer = setTimeout(() => {
                finish({ stdout: finalOutput || output });
              }, this.completionGraceMs);
            }
          }
          return parsed;
        },
      };
      const streamed = new Map<string, StreamLimit>();
      try {
        const running = sandbox.run({
          agent: observedAgent,
          prompt,
          maxIterations: 1,
          // Sandcastle 0.14 matches substrings and restarts its timer on every line.
          completionSignal: randomUUID(),
          name: `issue-${job.number}-${provider}-${role}`,
          signal: AbortSignal.any([signal, completion.signal]),
          logging: {
            type: "file",
            path: log,
            onAgentStreamEvent: (event) => {
              const limit =
                event.type === "raw" && adapter.streamQuota
                  ? adapter.streamLimit(event.line)
                  : undefined;
              if (limit) streamed.set(limit.type, limit);
              const found =
                event.type === "raw"
                  ? adapter.limitSignal(event.line, this.clock.now())
                  : undefined;
              if (event.type === "raw" && adapter.loginSignal(event.line))
                seen.login = true;
              if (
                found &&
                (!seen.limit || (!seen.limit.resetsAt && found.resetsAt))
              )
                seen.limit = found;
            },
          },
        });
        result = await Promise.race([running, completed]);
        usage = usageOf(result);
      } catch (error) {
        const failed = new StageFailure(
          (error as Error).message,
          log,
          seen.limit,
          true,
        );
        failed.login = seen.login;
        failed.agentFailed = true;
        (failed as NodeJS.ErrnoException).code = (
          error as NodeJS.ErrnoException
        ).code;
        throw failed;
      } finally {
        if (timer) clearTimeout(timer);
        if (adapter.streamQuota && (streamed.size || result))
          await this.recordStream?.(provider, [...streamed.values()])?.catch(
            () => {},
          );
      }
      // A completion timeout can return while the agent and its children still run.
      await stopAgent(sandbox, adapter.stopSignal);
      completion.abort();
      signal.throwIfAborted();
      let after = await this.git(["rev-parse", "HEAD"], cwd);
      if ((await this.git(["branch", "--show-current"], cwd)) !== job.branch) {
        await this.git(["checkout", "-f", job.branch], cwd);
        // A reviewer's commits must not ride along on the branch.
        if (role === "review") await this.git(["reset", "--hard", before], cwd);
        throw new StageFailure(
          "Agent changed the assigned branch",
          log,
          undefined,
          true,
          `Your last run switched branches. The host checked out \`${job.branch}\` again; stay on it.`,
        );
      }
      if (role === "review") {
        // A reviewer only reports: its commits are dropped, and whatever it left uncommitted is thrown away.
        const dirty =
          before !== after || (await this.git(["status", "--porcelain"], cwd));
        if (dirty) {
          await this.git(["reset", "--hard", before], cwd);
          await this.git(["clean", "-fd"], cwd);
        }
        if (before !== after)
          throw new StageFailure(
            REVIEWER_MODIFIED,
            log,
            undefined,
            true,
            `Your last review committed to the branch; the host reset it to ${before}. Do not commit; report findings only.`,
          );
        after = before;
      } else {
        const left = await this.git(["status", "--porcelain"], cwd);
        if (left) {
          const message = `${role} left uncommitted files; worktree preserved for continuation`;
          if (role !== "implementation") throw new Error(message);
          // Never committed by the host: the agent commits or deletes them.
          const paths = left
            .split("\n")
            .filter(Boolean)
            // The command trims stdout, so the first line may lack its leading space.
            .map((line) => line.replace(/^[ MADRCU?!]{1,2} /, ""));
          throw new StageFailure(
            message,
            log,
            undefined,
            true,
            `You left uncommitted files in the worktree. Commit them if they belong to the change, or delete them:\n${paths.join("\n")}`,
          );
        }
      }
      // The delta review only covers reviewedSha..head minus the pinned base, so the round must build on both.
      if (role === "implementation" && job.mergeFix) {
        // The round starts over from where it began, told which check failed.
        const failedCheck = async (check: string) => {
          await this.git(["reset", "--hard", before], cwd);
          await this.git(["clean", "-fd"], cwd);
          return new StageFailure(
            check,
            log,
            undefined,
            true,
            `Your last merge fix round failed a host check: ${check}. The host reset the branch to where the round began; try again.`,
          );
        };
        const contains = (commit: string) =>
          this.git(["merge-base", "--is-ancestor", commit, after], cwd).then(
            () => true,
            (error) => {
              if ((error as { code?: unknown }).code !== 1) throw error;
              return false;
            },
          );
        if (!(await contains(job.reviewedSha!)))
          throw await failedCheck(
            `Merge fix round dropped approved work: ${job.reviewedSha} is not in the new head`,
          );
        if (job.mergeFix.base && !(await contains(job.mergeFix.base)))
          throw await failedCheck(
            `Merge fix round did not commit the merge of ${job.mergeFix.base}`,
          );
        if (job.mergeFix.from && !(await contains(job.mergeFix.from)))
          throw await failedCheck(
            `Merge fix round dropped the pushed head ${job.mergeFix.from}`,
          );
        // --remerge-diff skips octopus merges.
        if (
          await this.git(
            ["rev-list", "--min-parents=3", `${job.reviewedSha}..${after}`],
            cwd,
          )
        )
          throw await failedCheck(
            "Merge fix round made a merge with more than two parents; merge only the pinned base",
          );
      }
      await this.git(["merge-base", "--is-ancestor", job.baseSha, after], cwd);
      if (after === job.baseSha) {
        const message = "No implementation commits were produced";
        if (role !== "implementation") throw new Error(message);
        throw new StageFailure(
          message,
          log,
          undefined,
          true,
          `${message}. Implement the issue and commit your work.`,
        );
      }
      // Format deterministically before verify and review instead of trusting the agent to remember.
      if (role === "implementation" && config.format.trim()) {
        const formatted = await this.check(
          sandbox,
          config.format,
          signal,
          "Formatter",
          log,
        );
        if (formatted.exitCode) {
          const message = `Formatter failed: ${config.format}`;
          throw new StageFailure(
            message,
            log,
            undefined,
            true,
            `${message}\n${fence(logTail(joined(formatted.stdout, formatted.stderr)))}`,
          );
        }
        if (await this.git(["status", "--porcelain"], cwd)) {
          await this.git(["add", "-A"], cwd);
          await this.git(
            ["commit", "--no-verify", "-m", "style: run project formatter"],
            cwd,
          );
          after = await this.git(["rev-parse", "HEAD"], cwd);
        }
      }
      // The command comes from the host config, not the agent-editable worktree.
      if (!config.verify.trim())
        return {
          stdout: result.stdout,
          sha: after,
          verification: "",
          log,
          usage: usageOf(result),
        };
      const ended = timing?.span("verify", job.number, { on: role });
      let verification;
      try {
        verification = await this.check(
          sandbox,
          config.verify,
          signal,
          "Host-required verification",
          log,
        );
      } catch (error) {
        ended?.({ result: "error" });
        throw error;
      }
      ended?.({ result: verification.exitCode ? "failed" : "passed" });
      if (verification.exitCode) {
        const tail = verifyTail(
          joined(verification.stdout, verification.stderr),
        );
        const message = `Host-required verification failed: ${config.verify}\n${tail}`;
        if (role === "review") {
          // The reviewer cannot change the code, so this head passed verify after implementation: flaky or environmental.
          const failure = new StageFailure(
            message,
            log,
            undefined,
            true,
            `Host-required verification passed on this same head after implementation and failed after review, so the failing test is likely flaky or load- or environment-dependent. Make that test deterministic rather than changing the feature to suit it. Verify output: ${config.verify}\n${fence(tail)}`,
          );
          failure.reviewStdout = result.stdout;
          throw failure;
        }
        if (role !== "implementation") throw new Error(message);
        throw new StageFailure(
          message,
          log,
          undefined,
          true,
          `Host-required verification failed: ${config.verify}\n${fence(tail)}`,
        );
      }
      return {
        stdout: result.stdout,
        sha: after,
        verification: verification.stdout.trim(),
        log,
        usage: usageOf(result),
      };
    } catch (error) {
      broken = error instanceof WorktreeBroken;
      if (usage && error instanceof Error)
        (error as StageFailure).usage ??= usage;
      throw error;
    } finally {
      // A no-op unless the agent is still running (cancel, timeout, failure).
      await stopAgent(sandbox, adapter.stopSignal);
      await this.sweep(sandbox, job.number);
      // A broken worktree is removed by the caller, so closing it may fail.
      const closed = broken
        ? await sandbox
            .close()
            .catch(() => ({}) as { preservedWorktreePath?: string })
        : await sandbox.close();
      if (closed.preservedWorktreePath)
        console.log(
          `[issue #${job.number}] preserved ${closed.preservedWorktreePath}`,
        );
    }
  }
  // The command is trusted, but what it runs is agent-written repo code: a sandbox with no agent, never the host.
  async verify(
    job: { number: number },
    sha: string,
    signal: AbortSignal = new AbortController().signal,
    ready: () => Promise<boolean> = async () => true,
  ): Promise<Verified> {
    const { config } = this;
    if (!config.verify.trim()) return { passed: true };
    // A timed-out install is retried in a fresh sandbox: the hung one is closed first, so two installs never share a worktree.
    for (let attempt = 1; ; attempt++) {
      if (!(await ready())) throw new Error("Verification cancelled");
      try {
        return await this.verifyOnce(job, sha, signal);
      } catch (error) {
        if (!(error instanceof InstallTimedOut)) throw error;
        if (attempt >= 3 || signal.aborted) throw error.timeout;
      }
    }
  }
  private async verifyOnce(
    job: { number: number },
    sha: string,
    signal: AbortSignal,
  ): Promise<Verified> {
    const { config } = this;
    const branch = `toddler/verify-${job.number}-${sha.slice(0, 12)}`;
    const log = join(
      this.root,
      ".sandcastle/logs",
      `issue-${job.number}-verify-${this.clock.now()}.log`,
    );
    const sandbox = await this.sandcastle.createSandbox({
      cwd: this.root,
      branch,
      baseBranch: sha,
      sandbox: this.sandboxProvider,
    });
    stripSignalListeners();
    try {
      if (config.install.trim()) {
        try {
          if (
            (await this.exec(sandbox, config.install, signal, { log })).exitCode
          )
            throw new Error(`Sandbox install failed: ${config.install}`);
        } catch (error) {
          if (error instanceof CommandTimedOut)
            throw new InstallTimedOut(error);
          throw error;
        }
      }
      // A hung verify is a failed one: the landing queue behind it moves.
      const { exitCode, stdout, stderr } = await this.exec(
        sandbox,
        config.verify,
        signal,
        { log },
      ).catch((error) => {
        if (!(error instanceof CommandTimedOut)) throw error;
        return {
          exitCode: 1,
          stdout: error.tail,
          stderr: `\n${error.message}`,
        };
      });
      return exitCode
        ? { passed: false, output: verifyTail(joined(stdout, stderr)) }
        : { passed: true };
    } finally {
      await this.sweep(sandbox, job.number);
      const closed = await sandbox.close();
      // Best effort, clean or dirty: a worktree sandcastle preserved is removed too, then the branch.
      // When nothing was left uncommitted, close() already removed the worktree.
      const path = closed?.preservedWorktreePath;
      for (const step of [
        ...(path
          ? [() => this.git(["worktree", "remove", "--force", path], this.root)]
          : []),
        () => this.git(["branch", "-D", branch], this.root),
      ])
        await step().catch((error) =>
          console.error(
            `[cleanup] verify ${branch}: ${(error as Error).message}`,
          ),
        );
    }
  }
  // Init's commands: an agent proposes the empty ones, each runs once in a fresh sandbox, only passes are kept.
  async proposeCommands(
    current: Record<InitField, string>,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<{
    commands: Partial<Record<InitField, string>>;
    notes: string[];
  }> {
    const commands: Partial<Record<InitField, string>> = {};
    const notes: string[] = [];
    const wanted = INIT_FIELDS.filter((field) => !current[field].trim());
    if (!wanted.length) return { commands, notes };
    let provider: Provider | undefined;
    for (const name of this.config.providers) {
      try {
        await this.providers[name].checkLogin();
        provider = name;
        break;
      } catch {
        /* Not signed in: try the next one. */
      }
    }
    if (!provider) {
      notes.push("No provider is available: commands not proposed.");
      return { commands, notes };
    }
    const chosen = provider;
    const sha = await this.git(["rev-parse", "HEAD"], this.root);
    const proposed = await this.inSandbox(sha, async (sandbox) => {
      const adapter = this.providers[chosen];
      const [model] = modelList(
        this.config.roles.implementation.models[chosen],
      );
      const effort = this.config.roles.implementation.efforts[chosen];
      const built = await adapter.buildAgent({
        sandcastle: this.sandcastle,
        model,
        effort,
      });
      if (built.setupCommand) {
        const setup = await this.exec(
          sandbox,
          `umask 077; ${built.setupCommand}`,
          signal,
          { stdin: built.setupStdin },
        );
        if (setup.exitCode) throw new Error("could not initialize login");
      }
      const over = new AbortController();
      const finished = new AbortController();
      void this.clock
        .wait(this.config.stageTimeoutMinutes * 60_000, finished.signal)
        .then(() => finished.signal.aborted || over.abort());
      try {
        const result = await sandbox.run({
          agent: built.agent,
          prompt: proposePrompt(wanted),
          maxIterations: 1,
          completionSignal: randomUUID(),
          name: `init-${chosen}`,
          signal: AbortSignal.any([signal, over.signal]),
        });
        await stopAgent(sandbox, adapter.stopSignal);
        return result.stdout;
      } finally {
        finished.abort();
      }
    }).catch((error) => {
      notes.push(`Commands not proposed: ${(error as Error).message}`);
      return undefined;
    });
    if (proposed === undefined) return { commands, notes };
    const found = /<toddler-commands>([\s\S]*?)<\/toddler-commands>/.exec(
      proposed,
    );
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(found?.[1] ?? "");
    } catch {
      notes.push("Commands not proposed: the agent gave no usable answer.");
      return { commands, notes };
    }
    const run: [InitField, string][] = [];
    for (const field of wanted) {
      const value = parsed[field];
      if (typeof value !== "string" || !value.trim()) continue;
      if (value.trim().includes("\n"))
        notes.push(`${field}: not run, the command is longer than one line.`);
      else run.push([field, value.trim()]);
    }
    if (!run.length) return { commands, notes };
    await this.inSandbox(sha, async (sandbox) => {
      for (const [field, text] of run) {
        try {
          const { exitCode, stdout, stderr } = await this.exec(
            sandbox,
            text,
            signal,
          );
          if (!exitCode) commands[field] = text;
          else
            notes.push(
              `${field}: \`${text}\` failed, not written. Last output:\n${joined(stdout, stderr).trimEnd().split("\n").slice(-10).join("\n")}`,
            );
        } catch (error) {
          if (!(error instanceof CommandTimedOut)) throw error;
          notes.push(`${field}: \`${text}\` ${error.reason}, not written.`);
        }
      }
    });
    return { commands, notes };
  }
  // A fresh sandbox on a throwaway branch at `sha`, removed afterwards.
  private async inSandbox<T>(
    sha: string,
    action: (sandbox: Sandbox) => Promise<T>,
  ): Promise<T> {
    const branch = `toddler/init-${this.clock.now()}-${randomUUID().slice(0, 8)}`;
    const sandbox = await this.sandcastle.createSandbox({
      cwd: this.root,
      branch,
      baseBranch: sha,
      sandbox: this.sandboxProvider,
    });
    stripSignalListeners();
    try {
      return await action(sandbox);
    } finally {
      await this.sweep(sandbox, 0);
      const closed = await sandbox.close();
      const path = closed?.preservedWorktreePath;
      for (const step of [
        ...(path
          ? [() => this.git(["worktree", "remove", "--force", path], this.root)]
          : []),
        () => this.git(["branch", "-D", branch], this.root),
      ])
        await step().catch((error) =>
          console.error(
            `[cleanup] init ${branch}: ${(error as Error).message}`,
          ),
        );
    }
  }
}
