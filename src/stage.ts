import { providerAdapters } from "./providers/index.ts";
import { join } from "node:path";
import type * as SandcastleModule from "@ai-hero/sandcastle";
import type { AgentProvider, CreateSandboxOptions } from "@ai-hero/sandcastle";
import type { Config, Provider, Role } from "./config.ts";
import {
  privateHomeAgent,
  stopAgent,
  stripSignalListeners,
  sweepSandbox,
} from "./agents.ts";
import type { LimitSignal } from "./providers/shared.ts";
import { logTail } from "./logtail.ts";
import type { Command } from "./process.ts";
import type { Clock } from "./scheduler.ts";
import { skillLinks } from "./skills.ts";
import type { Job } from "./runner.ts";

export type SandcastleApi = Pick<
  typeof SandcastleModule,
  "createSandbox" | "codex" | "claudeCode"
>;
export type SandboxProvider = CreateSandboxOptions["sandbox"];
export interface Authentication {
  codex: () => Promise<string>;
  claude: () => Promise<string>;
}

// A host git failure: ends the run.
export class HostError extends Error {}
// Anything else that goes wrong in a stage: pauses the issue, with the log.
export class StageFailure extends Error {
  log?: string;
  // Set when the provider refused the session for its own usage limit.
  limit?: LimitSignal;
  constructor(message: string, log?: string, limit?: LimitSignal) {
    super(message);
    this.log = log;
    this.limit = limit;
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
  authentication: Authentication;
  clock: Clock;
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
  authentication: Authentication;
  clock: Clock;
  constructor(options: StageOptions) {
    this.sandcastle = options.sandcastle;
    this.sandboxProvider = options.sandboxProvider;
    this.config = options.config;
    this.root = options.root;
    this.gitCommand = options.git;
    this.authentication = options.authentication;
    this.clock = options.clock;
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
      );
    }
  }
  private async runIn(
    { job, provider, role, prompt, signal }: StageRequest,
    seen: { log?: string; limit?: LimitSignal },
  ): Promise<StageResult> {
    const { config, sandcastle } = this;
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
        throw new Error(`Sandbox install failed: ${config.install}`);
      let agent: AgentProvider;
      const model = config.roles[role].models[provider];
      const effort = config.roles[role].efforts[provider];
      const auth =
        provider === "codex" ? await this.authentication.codex() : undefined;
      const setupCommand =
        `umask 077; ${skillLinks(config.roles[role].skills)}` +
        (provider === "codex"
          ? ' && mkdir -p "$HOME/.codex" && cat > "$HOME/.codex/auth.json"'
          : "");
      const setup = await sandbox.exec(
        setupCommand,
        auth === undefined ? {} : { stdin: auth },
      );
      if (setup.exitCode)
        throw new Error("Could not initialize isolated skills and login");
      if (provider === "codex") {
        agent = sandcastle.codex(model, {
          captureSessions: false,
          effort: config.roles[role].efforts.codex,
        });
      } else {
        agent = sandcastle.claudeCode(model, {
          captureSessions: false,
          effort: config.roles[role].efforts.claude,
          env: {
            CLAUDE_CODE_OAUTH_TOKEN: await this.authentication.claude(),
            CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
          },
        });
      }
      agent = privateHomeAgent(agent, provider);
      console.log(
        `[issue #${job.number}] ${role}: ${provider} (${model}${effort ? `, ${effort}` : ""})`,
      );
      const cwd = sandbox.worktreePath;
      if ((await this.git(["branch", "--show-current"], cwd)) !== job.branch)
        throw new Error("Unexpected worktree branch");
      // A merge fix round starts from the pushed head and the host's merge of the pinned base; a merge still in progress is kept.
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
                  ? providerAdapters[provider].limitSignal(
                      event.line,
                      this.clock.now(),
                    )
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
        throw new StageFailure((error as Error).message, log, seen.limit);
      }
      signal.throwIfAborted();
      let after = await this.git(["rev-parse", "HEAD"], cwd);
      if ((await this.git(["branch", "--show-current"], cwd)) !== job.branch)
        throw new Error("Agent changed the assigned branch");
      if (await this.git(["status", "--porcelain"], cwd))
        throw new Error(
          `${role} left uncommitted files; worktree preserved for continuation`,
        );
      if (role === "review" && before !== after)
        throw new Error("Reviewer modified commits; approval rejected");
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
      if (after === job.baseSha)
        throw new Error("No implementation commits were produced");
      // Format deterministically before verify and review instead of trusting the agent to remember.
      if (role === "implementation" && config.format.trim()) {
        if ((await sandbox.exec(config.format)).exitCode)
          throw new Error(`Formatter failed: ${config.format}`);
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
      if (verification.exitCode)
        throw new Error(
          `Host-required verification failed: ${config.verify}\n${logTail(joined(verification.stdout, verification.stderr))}`,
        );
      return {
        stdout: result.stdout,
        sha: after,
        verification: verification.stdout.trim(),
        log,
      };
    } finally {
      // A no-op unless the agent is still running (cancel, timeout, failure).
      await stopAgent(sandbox, provider);
      await sweepSandbox(sandbox, job.number);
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
      await sweepSandbox(sandbox, job.number);
      await sandbox.close();
      // Best effort: a preserved worktree keeps its branch.
      await this.git(["branch", "-D", branch], this.root).catch(() => {});
    }
  }
}
