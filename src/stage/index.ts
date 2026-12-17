// Owns the Stage: one stage in a sandbox, its run and verify; leaves its error types to errors.ts and stage order to the Runner.
// Loaded first: later imports reach runner/outage.ts, which extends HostError at load.
export * from "./errors.ts";
export {
  createSandbox,
  discardSandbox,
  exec,
  type SandboxHost,
} from "./sandbox.ts";
import type { ProviderAdapters } from "../providers/index.ts";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type * as SandcastleModule from "@ai-hero/sandcastle";
import type { CreateSandboxOptions } from "@ai-hero/sandcastle";
import {
  modelList,
  type Config,
  type Provider,
  type Role,
} from "../config/index.ts";
import { stopAgent } from "../sandbox/index.ts";
import { sweepSandbox } from "../sandbox/index.ts";
import type { LimitSignal } from "../providers/index.ts";
import type { StreamLimit } from "../providers/index.ts";
import { runAgent, usageOf } from "./agent-run.ts";
import { verifySha } from "./verify.ts";
import { checkDirtyTree, checkMergeFix, checkReviewer } from "./checks.ts";
import { fence, logTail, verifyTail } from "../logtail.ts";
import {
  abortUnfinished,
  check,
  closeSandbox,
  createSandbox,
  discardSandbox,
  exec,
  git,
  joined,
  ontoBase,
  removeWorktree,
  span,
  type Sandbox,
  type SandboxHost,
} from "./sandbox.ts";

import type { Command } from "../process.ts";
import type { Clock } from "../scheduler.ts";
import { skillLinks } from "../skills.ts";
import type { Job, State } from "../jobs.ts";
import type { Finding } from "../findings/index.ts";
import {
  CommandTimedOut,
  HostError,
  StageFailure,
  WorktreeBroken,
} from "./errors.ts";
import type { Timing } from "../timing.ts";

export type SandcastleApi = Pick<
  typeof SandcastleModule,
  "createSandbox" | "codex" | "claudeCode"
>;
export type SandboxProvider = CreateSandboxOptions["sandbox"];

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
  // A finder session: a throwaway branch on the landed base, nothing kept but the findings block it ends with.
  finder?: boolean;
  // A finder session on this scratch repository instead of the project: red-team only.
  repo?: string;
}
// One finder charter session never runs longer than this.
export const FINDER_MINUTES = 90;
export type Verified = { passed: true } | { passed: false; output: string };
// What Runner and Landing need from a stage; tests give a fake.
export interface StageRunner {
  score?(
    sha: string,
    provider: Provider,
    model: string,
    prompt: string,
    signal: AbortSignal,
  ): Promise<string>;
  run(request: StageRequest): Promise<StageResult>;
  // Replays findings' repro commands on the base in sandboxes with no agent; absent: all kept.
  replay?(
    findings: Finding[],
    state: State,
    baseBranch: string,
    signal: AbortSignal,
    repo?: string,
  ): Promise<Finding[]>;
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

// Everything inside one sandbox: setup, the agent, the checks after it, verify, teardown.
export const INIT_FIELDS = ["install", "format", "verify"] as const;
export type InitField = (typeof INIT_FIELDS)[number];
const proposePrompt = (fields: readonly InitField[]) =>
  `Read this codebase and propose shell commands for: ${fields.join(", ")}.
install installs dependencies from the committed lockfile in a fresh checkout (e.g. "npm ci"); format formats the code in place (e.g. "npm run format"); verify checks the project and exits 0 when it is healthy (e.g. "npm test").
Each command must be ONE line and run from the repository root. Leave out a field you cannot find a real command for. Do not modify files or commit.
End with exactly one block, for example:
<toddler-commands>{"install": "npm ci", "format": "npm run format", "verify": "npm test"}</toddler-commands>`;
export class Stage implements StageRunner {
  async score(
    sha: string,
    provider: Provider,
    model: string,
    prompt: string,
    signal: AbortSignal,
  ): Promise<string> {
    // Claude can run project hooks before its tool restrictions take effect.
    if (provider === "claude")
      throw new Error("Read-only scoring is unavailable for Claude");
    return this.inSandbox(sha, async (sandbox) => {
      const adapter = this.providers[provider];
      const built = await adapter.buildAgent({
        sandcastle: this.sandcastle,
        model,
      });
      if (built.setupCommand) {
        const setup = await exec(
          this.host,
          sandbox,
          `umask 077; ${built.setupCommand}`,
          signal,
          { stdin: built.setupStdin },
        );
        if (setup.exitCode)
          throw new Error("Could not initialize scoring agent");
      }
      const agent = {
        ...built.agent,
        buildPrintCommand: (
          options: Parameters<typeof built.agent.buildPrintCommand>[0],
        ) => {
          const command = built.agent.buildPrintCommand(options);
          const bypass =
            provider === "codex"
              ? "--dangerously-bypass-approvals-and-sandbox"
              : "--dangerously-skip-permissions";
          if (!command.command.includes(bypass))
            throw new Error("Cannot enforce read-only scoring");
          return {
            ...command,
            command:
              provider === "codex"
                ? command.command.replace(bypass, "--sandbox read-only")
                : command.command.replace(bypass, "--tools= "),
          };
        },
      };
      try {
        const result = await sandbox.run({
          agent,
          prompt,
          maxIterations: 1,
          completionSignal: randomUUID(),
          name: `score-${provider}`,
          signal,
        });
        return result.stdout;
      } finally {
        await stopAgent(sandbox, adapter.stopSignal);
      }
    });
  }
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
  // What the sandbox helpers use of this stage; reads through, so a field reassigned later shows.
  private readonly host: SandboxHost;
  constructor(options: StageOptions) {
    const stage = this;
    this.host = {
      get config() {
        return stage.config;
      },
      get root() {
        return stage.root;
      },
      get gitCommand() {
        return stage.gitCommand;
      },
      get clock() {
        return stage.clock;
      },
      get sandcastle() {
        return stage.sandcastle;
      },
      get sandboxProvider() {
        return stage.sandboxProvider;
      },
      get sweep() {
        return stage.sweep;
      },
    };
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
  async run(request: StageRequest): Promise<StageResult> {
    const seen: { log?: string; limit?: LimitSignal; login?: boolean } = {};
    const over = new AbortController();
    const done = new AbortController();
    const minutes = request.finder
      ? FINDER_MINUTES
      : this.config.stageTimeoutMinutes;
    void this.clock
      .wait(minutes * 60_000, done.signal)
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
        const limit = span(minutes);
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
        await removeWorktree(this.host, error.path);
        // Whatever a reviewer committed before breaking git stays off the branch.
        if (request.role === "review" && request.job.implementationSha)
          await git(
            this.host,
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
      finder,
      repo,
    }: StageRequest,
    seen: { log?: string; limit?: LimitSignal; login?: boolean },
  ): Promise<StageResult> {
    const { config, sandcastle } = this;
    const adapter = this.providers[provider];
    signal.throwIfAborted();
    if (finder)
      return this.findIn(
        { job, provider, model: reserved, role, prompt, signal, repo },
        seen,
      );
    const sandbox = await createSandbox(this.host, job.branch, job.baseSha);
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
        (await exec(this.host, sandbox, config.install, signal, { log }))
          .exitCode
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
      const setup = await exec(
        this.host,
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
      let current = await git(this.host, ["branch", "--show-current"], cwd);
      if (resumed || current !== job.branch) {
        await abortUnfinished(this.host, cwd);
        current = await git(this.host, ["branch", "--show-current"], cwd);
      }
      if (current !== job.branch) throw new Error("Unexpected worktree branch");
      // A merge fix round builds on the approved head, which already holds the base; a reviewer must see the head as it was implemented.
      if (role === "implementation" && !job.mergeFix)
        await ontoBase(this.host, cwd, job);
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
      const before = await git(this.host, ["rev-parse", "HEAD"], cwd);
      const {
        result,
        usage: reported,
        completion,
      } = await runAgent({
        agent,
        adapter,
        sandbox,
        prompt,
        role,
        job,
        provider,
        log,
        signal,
        seen,
        clock: this.clock,
        completionGraceMs: this.completionGraceMs,
        recordStream: this.recordStream,
      });
      usage = reported;
      // A completion timeout can return while the agent and its children still run.
      await stopAgent(sandbox, adapter.stopSignal);
      completion.abort();
      signal.throwIfAborted();
      let after = await git(this.host, ["rev-parse", "HEAD"], cwd);
      if (
        (await git(this.host, ["branch", "--show-current"], cwd)) !== job.branch
      ) {
        await git(this.host, ["checkout", "-f", job.branch], cwd);
        // A reviewer's commits must not ride along on the branch.
        if (role === "review")
          await git(this.host, ["reset", "--hard", before], cwd);
        throw new StageFailure(
          "Agent changed the assigned branch",
          log,
          undefined,
          true,
          `Your last run switched branches. The host checked out \`${job.branch}\` again; stay on it.`,
        );
      }
      if (role === "review") {
        await checkReviewer(this.host, cwd, log, before, after);
        after = before;
      } else await checkDirtyTree(this.host, cwd, log, role);
      // The delta review only covers reviewedSha..head minus the pinned base, so the round must build on both.
      if (role === "implementation")
        await checkMergeFix(this.host, cwd, log, job, before, after);
      await git(
        this.host,
        ["merge-base", "--is-ancestor", job.baseSha, after],
        cwd,
      );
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
        const formatted = await check(
          this.host,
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
        if (await git(this.host, ["status", "--porcelain"], cwd)) {
          await git(this.host, ["add", "-A"], cwd);
          await git(
            this.host,
            ["commit", "--no-verify", "-m", "style: run project formatter"],
            cwd,
          );
          after = await git(this.host, ["rev-parse", "HEAD"], cwd);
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
        verification = await check(
          this.host,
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
      const closed = await closeSandbox(this.host, sandbox, job.number, broken);
      if (closed.preservedWorktreePath)
        console.log(
          `[issue #${job.number}] preserved ${closed.preservedWorktreePath}`,
        );
    }
  }
  // A finder session: a fresh worktree on the landed base. The throwaway branch is deleted afterwards, so whatever the session committed never reaches the base.
  private async findIn(
    {
      job,
      provider,
      model: reserved,
      role,
      prompt,
      signal,
      repo,
    }: Pick<
      StageRequest,
      "job" | "provider" | "model" | "role" | "prompt" | "signal" | "repo"
    >,
    seen: { log?: string; limit?: LimitSignal; login?: boolean },
  ): Promise<StageResult> {
    const { config, sandcastle } = this;
    const adapter = this.providers[provider];
    const host = repo ? { ...this.host, root: repo } : this.host;
    const sandbox = await createSandbox(host, job.branch, job.baseSha);
    try {
      const log = join(
        this.root,
        ".sandcastle/logs",
        `finder-${provider}-${this.clock.now()}.log`,
      );
      seen.log = log;
      // A scratch repository has no lockfile to install from.
      if (
        !repo &&
        config.install.trim() &&
        (await exec(this.host, sandbox, config.install, signal, { log }))
          .exitCode
      )
        throw new StageFailure(
          `Sandbox install failed: ${config.install}`,
          undefined,
          undefined,
          true,
        );
      // The testing finder runs as the review role, on its models and effort with the testing role's skills; a security session is its own role for all three.
      const finder = role === "security" ? "security" : "testing";
      const model =
        reserved ?? modelList(config.roles[role].models[provider])[0];
      const effort = config.roles[role].efforts[provider];
      const built = await adapter.buildAgent({ sandcastle, model, effort });
      const setup = await exec(
        host,
        sandbox,
        `umask 077; ${skillLinks(config.roles[finder].skills)}${built.setupCommand ? ` && ${built.setupCommand}` : ""}`,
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
        `[finder] ${provider} (${model}${effort ? `, ${effort}` : ""})`,
      );
      const { result, usage, completion } = await runAgent({
        agent: built.agent,
        adapter,
        sandbox,
        prompt,
        role: finder,
        job,
        provider,
        log,
        signal,
        seen,
        clock: this.clock,
        completionGraceMs: this.completionGraceMs,
        recordStream: this.recordStream,
      });
      await stopAgent(sandbox, adapter.stopSignal);
      completion.abort();
      signal.throwIfAborted();
      return {
        stdout: result.stdout,
        sha: job.baseSha,
        verification: "",
        log,
        usage,
      };
    } finally {
      await stopAgent(sandbox, adapter.stopSignal);
      await discardSandbox(host, sandbox, job.number, job.branch, "finder");
    }
  }
  async replay(
    findings: Finding[],
    state: State,
    baseBranch: string,
    signal: AbortSignal,
    repo?: string,
  ): Promise<Finding[]> {
    // Loaded on use: replay.ts imports this file.
    const { replayFindings } = await import("../findings/index.ts");
    const host = repo ? { ...this.host, root: repo } : this.host;
    return replayFindings(host, findings, state, baseBranch, signal);
  }
  // The command is trusted, but what it runs is agent-written repo code: a sandbox with no agent, never the host.
  async verify(
    job: { number: number },
    sha: string,
    signal: AbortSignal = new AbortController().signal,
    ready: () => Promise<boolean> = async () => true,
  ): Promise<Verified> {
    return verifySha(
      {
        host: this.host,
        config: this.config,
        root: this.root,
        clock: this.clock,
      },
      job,
      sha,
      signal,
      ready,
    );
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
    const sha = await git(this.host, ["rev-parse", "HEAD"], this.root);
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
        const setup = await exec(
          this.host,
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
          const { exitCode, stdout, stderr } = await exec(
            this.host,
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
    const sandbox = await createSandbox(this.host, branch, sha);
    try {
      return await action(sandbox);
    } finally {
      await discardSandbox(this.host, sandbox, 0, branch, "init");
    }
  }
}
