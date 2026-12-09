import type { ProviderAdapters } from "./providers/index.ts";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import type * as SandcastleModule from "@ai-hero/sandcastle";
import type { CreateSandboxOptions } from "@ai-hero/sandcastle";
import type { Config, Provider, Role } from "./config.ts";
import { stopAgent, stripSignalListeners, sweepSandbox } from "./agents.ts";
import type { LimitSignal } from "./providers/shared.ts";
import { fence, logTail } from "./logtail.ts";
import type { Command } from "./process.ts";
import type { Clock } from "./scheduler.ts";
import { skillLinks } from "./skills.ts";
import type { Job } from "./jobs.ts";

export type SandcastleApi = Pick<
  typeof SandcastleModule,
  "createSandbox" | "codex" | "claudeCode"
>;
export type SandboxProvider = CreateSandboxOptions["sandbox"];

// Not a plain failure: the reviewer's commits stay on the branch, so a human looks.
export const REVIEWER_MODIFIED = "Reviewer modified commits; approval rejected";
// A host git failure: ends the run.
export class HostError extends Error {}
// Anything else that goes wrong in a stage: pauses the issue, with the log.
export class StageFailure extends Error {
  log?: string;
  // Set when the provider refused the session for its own usage limit.
  limit?: LimitSignal;
  // Install, setup, idle timeout or agent error: the same stage may simply run again, within the failure budget.
  plain: boolean;
  // What the implementer is told when the stage runs again: the agent's own mistake, not an infrastructure fault.
  note?: string;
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
  }
}

export interface StageResult {
  stdout: string;
  sha: string;
  verification: string;
  log: string;
}
export type StageJob = Pick<
  Job,
  "number" | "branch" | "baseSha" | "mergeFix" | "reviewedSha"
>;
export interface StageRequest {
  job: StageJob;
  provider: Provider;
  role: Role;
  prompt: string;
  signal: AbortSignal;
  // First stage of a job a dead run left mid-stage: git operations it left half-done are aborted first.
  resumed?: boolean;
}
export type Verified = { passed: true } | { passed: false; output: string };
// What Runner and Landing need from a stage; tests give a fake.
export interface StageRunner {
  run(request: StageRequest): Promise<StageResult>;
  verify(job: { number: number }, sha: string): Promise<Verified>;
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
}

const joined = (stdout: string, stderr: string) =>
  stdout && !stdout.endsWith("\n") ? `${stdout}\n${stderr}` : stdout + stderr;

// Everything inside one sandbox: setup, the agent, the checks after it, verify, teardown.
export class Stage implements StageRunner {
  sandcastle: SandcastleApi;
  sandboxProvider: SandboxProvider;
  config: Config;
  root: string;
  gitCommand: Command;
  providers: ProviderAdapters;
  clock: Clock;
  sweep: typeof sweepSandbox;
  constructor(options: StageOptions) {
    this.sandcastle = options.sandcastle;
    this.sandboxProvider = options.sandboxProvider;
    this.config = options.config;
    this.root = options.root;
    this.gitCommand = options.git;
    this.providers = options.providers;
    this.clock = options.clock;
    this.sweep = options.sweep ?? sweepSandbox;
  }
  // Host git: a failure ends the run, except the exit 1 of merge-base.
  private async git(args: string[], cwd: string): Promise<string> {
    try {
      return await this.gitCommand("git", args, { cwd });
    } catch (error) {
      if ((error as { code?: unknown }).code === 1 && args[0] === "merge-base")
        throw error;
      throw new HostError((error as Error).message);
    }
  }
  async run(request: StageRequest): Promise<StageResult> {
    const seen: { log?: string; limit?: LimitSignal } = {};
    try {
      return await this.runIn(request, seen);
    } catch (error) {
      if (error instanceof HostError) throw error;
      throw new StageFailure(
        (error as Error).message,
        (error as StageFailure).log ?? seen.log,
        (error as StageFailure).limit ?? seen.limit,
        (error as StageFailure).plain === true,
        (error as StageFailure).note,
      );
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
    { job, provider, role, prompt, signal, resumed }: StageRequest,
    seen: { log?: string; limit?: LimitSignal },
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
    try {
      signal.throwIfAborted();
      // Each stage gets a fresh worktree without ignored files such as node_modules, so install from the committed lockfile.
      if (
        config.install.trim() &&
        (await sandbox.exec(config.install)).exitCode
      )
        throw new StageFailure(
          `Sandbox install failed: ${config.install}`,
          undefined,
          undefined,
          true,
        );
      const model = config.roles[role].models[provider];
      const effort = config.roles[role].efforts[provider];
      const built = await adapter.buildAgent({ sandcastle, model, effort });
      const { agent } = built;
      const setup = await sandbox.exec(
        `umask 077; ${skillLinks(config.roles[role].skills)}${built.setupCommand ? ` && ${built.setupCommand}` : ""}`,
        built.setupStdin === undefined ? {} : { stdin: built.setupStdin },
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
      if (
        resumed ||
        (await this.git(["branch", "--show-current"], cwd)) !== job.branch
      )
        await this.abortUnfinished(cwd);
      if ((await this.git(["branch", "--show-current"], cwd)) !== job.branch)
        throw new Error("Unexpected worktree branch");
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
      const log = join(
        this.root,
        ".sandcastle/logs",
        `issue-${job.number}-${provider}-${role}-${this.clock.now()}.log`,
      );
      seen.log = log;
      let result;
      try {
        result = await sandbox.run({
          agent,
          prompt,
          maxIterations: 1,
          name: `issue-${job.number}-${provider}-${role}`,
          signal,
          logging: {
            type: "file",
            path: log,
            onAgentStreamEvent: (event) => {
              const found =
                event.type === "raw"
                  ? adapter.limitSignal(event.line, this.clock.now())
                  : undefined;
              if (
                found &&
                (!seen.limit || (!seen.limit.resetsAt && found.resetsAt))
              )
                seen.limit = found;
            },
          },
        });
      } catch (error) {
        throw new StageFailure((error as Error).message, log, seen.limit, true);
      }
      signal.throwIfAborted();
      let after = await this.git(["rev-parse", "HEAD"], cwd);
      if ((await this.git(["branch", "--show-current"], cwd)) !== job.branch)
        throw new Error("Agent changed the assigned branch");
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
      if (role === "review" && before !== after)
        throw new Error(REVIEWER_MODIFIED);
      // The delta review only covers reviewedSha..head minus the pinned base, so the round must build on both.
      if (role === "implementation" && job.mergeFix) {
        const contains = (commit: string) =>
          this.git(["merge-base", "--is-ancestor", commit, after], cwd).then(
            () => true,
            (error) => {
              if ((error as { code?: unknown }).code !== 1) throw error;
              return false;
            },
          );
        if (!(await contains(job.reviewedSha!)))
          throw new Error(
            `Merge fix round dropped approved work: ${job.reviewedSha} is not in the new head`,
          );
        if (job.mergeFix.base && !(await contains(job.mergeFix.base)))
          throw new Error(
            `Merge fix round did not commit the merge of ${job.mergeFix.base}`,
          );
        if (job.mergeFix.from && !(await contains(job.mergeFix.from)))
          throw new Error(
            `Merge fix round dropped the pushed head ${job.mergeFix.from}`,
          );
        // --remerge-diff skips octopus merges.
        if (
          await this.git(
            ["rev-list", "--min-parents=3", `${job.reviewedSha}..${after}`],
            cwd,
          )
        )
          throw new Error(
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
        const formatted = await sandbox.exec(config.format);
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
        return { stdout: result.stdout, sha: after, verification: "", log };
      const verification = await sandbox.exec(config.verify);
      if (verification.exitCode) {
        const tail = logTail(joined(verification.stdout, verification.stderr));
        const message = `Host-required verification failed: ${config.verify}\n${tail}`;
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
      };
    } finally {
      // A no-op unless the agent is still running (cancel, timeout, failure).
      await stopAgent(sandbox, adapter.stopSignal);
      await this.sweep(sandbox, job.number);
      const closed = await sandbox.close();
      if (closed.preservedWorktreePath)
        console.log(
          `[issue #${job.number}] preserved ${closed.preservedWorktreePath}`,
        );
    }
  }
  // The command is trusted, but what it runs is agent-written repo code: a sandbox with no agent, never the host.
  async verify(job: { number: number }, sha: string): Promise<Verified> {
    const { config } = this;
    if (!config.verify.trim()) return { passed: true };
    const branch = `toddler/verify-${job.number}-${sha.slice(0, 12)}`;
    const sandbox = await this.sandcastle.createSandbox({
      cwd: this.root,
      branch,
      baseBranch: sha,
      sandbox: this.sandboxProvider,
    });
    stripSignalListeners();
    try {
      if (
        config.install.trim() &&
        (await sandbox.exec(config.install)).exitCode
      )
        throw new Error(`Sandbox install failed: ${config.install}`);
      const { exitCode, stdout, stderr } = await sandbox.exec(config.verify);
      return exitCode
        ? { passed: false, output: logTail(joined(stdout, stderr)) }
        : { passed: true };
    } finally {
      await this.sweep(sandbox, job.number);
      await sandbox.close();
      // Best effort: a preserved worktree keeps its branch.
      await this.git(["branch", "-D", branch], this.root).catch(() => {});
    }
  }
}
