import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Runner, type Job } from "../src/runner/index.ts";
import {
  Stage,
  type StageRequest,
  type StageResult,
  type StageRunner,
  type Verified,
} from "../src/stage/index.ts";
import {
  defaults,
  type Config,
  type Provider,
  type Role,
} from "../src/config/index.ts";
import type { Reading } from "../src/quota/reading.ts";
import type { Polled } from "../src/forge/index.ts";
import { codexAdapter } from "../src/providers/codex/index.ts";
import { claudeAdapter } from "../src/providers/claude/index.ts";
import { providerAdapters } from "../src/providers/index.ts";
import { prompt } from "../src/runner/prompts.ts";

// Test doubles implement only what each test exercises.
export const fake = <T>(value: unknown) => value as T;

// Stage runs every sandbox command as `exec 2>&1; <command>`; fakes see the bare command.
export function bareExec<T>(sandcastle: unknown): T {
  const sc = sandcastle as {
    createSandbox?: (options: never) => Promise<{
      exec: (c: string, o?: unknown) => unknown;
    }>;
  };
  const create = sc.createSandbox;
  if (!create || (sc as { raw?: boolean }).raw) return sc as T;
  return {
    ...sc,
    createSandbox: async (options: never) => {
      const sandbox = await create(options);
      return new Proxy(sandbox, {
        get: (target, key) =>
          key === "exec"
            ? (c: string, o?: unknown) =>
                target.exec(c.replace(/^exec 2>&1; /, ""), o)
            : Reflect.get(target, key, target),
      });
    },
  } as T;
}
export const config: Config = {
  ...defaults,
  landing: "hold",
  maxParallelIssues: 2,
  repository: "example/repo",
  verify: "make check",
  install: "",
  format: "",
};
// The shipped role prompts, read once so a scenario's stage path reads no file. While a file read is in flight, the
// run loop's poll wait moves the fake clock two minutes every event-loop turn: on a busy machine an hour passed before
// the stage started, and a --for deadline cancelled it.
const shipped: Partial<Record<Role, string>> = {
  implementation: await prompt({ root: "", config }, "implementation"),
  review: await prompt({ root: "", config }, "review"),
};

export const usage = (remainingPercent: number): Reading => ({
  fiveHour: {
    remainingPercent,
    resetsAt: Math.floor(Date.now() / 1000) + 1000,
  },
  weekly: null,
  weeklyByModel: {},
  observedAt: Date.now(),
  allowed: null,
});
export const issue = (number: number, labels: string[] = ["toddler"]) => ({
  number,
  labels,
  title: `Issue ${number}`,
  body: "## What to build\n\nFix the behavior\n\n## Acceptance criteria\n\n- [ ] The behavior is fixed",
});
export const report = (verdict = "approved") =>
  `<sandcastle-review>${JSON.stringify({
    verdict,
    findings: verdict === "approved" ? [] : ["Fix incorrect handling"],
    summary: "Corrected the handling",
    validation: "Checks passed",
  })}</sandcastle-review>`;

// First ask keeps configured order, the next reverses it: implementation on one provider, review on the other.
export const alternating = () => {
  let asks = 0;
  return ({ candidates }: { candidates: { provider: Provider }[] }) => {
    const order = candidates.map((c) => c.provider);
    return asks++ % 2 ? order.reverse() : order;
  };
};
// A wait that only an abort ends: the poll wait while a stage holds the slot.
export const parked = (signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) resolve();
    else signal?.addEventListener("abort", () => resolve());
  });

// A Stage whose agent work a test scripts: `impl` answers run, `verified` answers verify.
export class FakeStage implements StageRunner {
  score: NonNullable<StageRunner["score"]> = async () => {
    throw new Error("no scorer scripted");
  };
  impl: (
    job: StageRequest["job"],
    provider: Provider,
    role: Role,
    prompt: string,
  ) => Promise<Omit<StageResult, "log"> & { log?: string }> = async () => {
    throw new Error("no stage scripted");
  };
  verified: Verified = { passed: true };
  async run({ job, provider, role, prompt }: StageRequest) {
    return { log: "", ...(await this.impl(job, provider, role, prompt)) };
  }
  async verify() {
    return this.verified;
  }
}
export const stub = (runner: Runner) => runner.stages as FakeStage;
const limits = new Set<{ ms: number; resolve: () => void }>();
// The fake clock passes `minutes` for the stage: every command or stage limit that short is hit.
export const elapse = (minutes: number) => {
  for (const due of limits)
    if (due.ms <= minutes * 60_000) {
      limits.delete(due);
      due.resolve();
    }
};
// Stage setup commands (skill links, a provider's login file) write under $HOME, and a fake sandbox may run them on
// the host. Stage tests therefore run with HOME in a scratch folder, so no test can touch the developer's real
// ~/.codex, ~/.claude or ~/.agents. Set once per process: the scratch folder goes with the fixture root.
let home: string | undefined;
function scratchHome(): void {
  if (home) return;
  home = join(scratchRoot(), "home");
  mkdirSync(home, { recursive: true });
  process.env.HOME = home;
}

// The real Stage over a fake sandcastle, on whatever git the runner has now.
export function realStage(
  runner: Runner,
  sandcastle: unknown = {
    codex: (model: string) => ({
      model,
      buildPrintCommand: () => ({ command: "cli", stdin: "" }),
    }),
    claudeCode: (model: string) => ({
      model,
      buildPrintCommand: () => ({ command: "cli", stdin: "" }),
    }),
    createSandbox: async ({ branch }: { branch: string }) => ({
      worktreePath: `/fixture/${branch}`,
      close: async () => ({}),
      exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
      run: async ({ name }: { name: string }) => ({
        stdout: name.endsWith("review") ? report() : "done",
      }),
    }),
  },
  providers = {
    codex: codexAdapter(async () => ""),
    claude: claudeAdapter(async () => ""),
  },
) {
  limits.clear();
  scratchHome();
  const stage = new Stage({
    sandcastle: bareExec(sandcastle),
    sandboxProvider: fake({}),
    config: runner.config,
    root: runner.root,
    git: (file, args, options) => runner.gitCommand(file, args, options),
    providers,
    sweep: async () => [],
    clock: {
      now: () => runner.clock.now(),
      // A command or stage limit only passes when a test says so, with elapse().
      wait: (ms, signal) =>
        ms >= runner.config.commandTimeoutMinutes * 60_000
          ? new Promise<void>((resolve) => {
              const due = { ms, resolve };
              limits.add(due);
              signal?.addEventListener("abort", () => {
                limits.delete(due);
                resolve();
              });
            })
          : runner.clock.wait(ms, signal),
    },
  });
  runner.stages = stage;
  return stage;
}

// A stage writes its logs under the runner root, and an over-cap verify writes 50 MiB there. The default root is a
// folder of this test process's own, removed when the process exits, so a test run leaves no log behind. It sits in the
// checkout's ignored node_modules/.cache, not the system temp folder: the sweep leaves every worktree under the temp
// folder alone, so a root there would hide the managed worktrees the cleanup tests expect it to remove.
let scratch: string | undefined;
function scratchRoot(): string {
  if (!scratch) {
    const parent = fileURLToPath(
      new URL("../node_modules/.cache/", import.meta.url),
    );
    mkdirSync(parent, { recursive: true });
    const made = mkdtempSync(join(parent, "runner-fixture-"));
    process.once("exit", () => rmSync(made, { recursive: true, force: true }));
    scratch = made;
  }
  return scratch;
}

export function fixture(overrides: Partial<Config> = {}, root = scratchRoot()) {
  const none = overrides.forge === "none",
    events: string[][] = [],
    delivered = new Set<string>(),
    state = { repository: config.repository, jobs: {} as Record<number, Job> };
  const quotas = {
    available: (_name: Provider) => true,
    refresh: async () => {},
    stop: () => {},
    reading: (_name: Provider) => usage(50),
    stops: (_name: Provider) => [],
    retryAt: (_name: Provider) => undefined,
    loginStops: () => [],
    now: () => Date.now(),
  };
  // Runner scenarios never read the host's real login.
  for (const adapter of Object.values(providerAdapters))
    adapter.loginLeft = async () => undefined;
  let skew = 0;
  const runner = new Runner({
    root,
    config: { ...config, ...overrides },
    stage: new FakeStage(),
    freeSpace: async () => 10_000_000_000,
    quotas: fake(quotas),
    state,
    save: () => {},
    git: async (_file, args = [], options) => {
      events.push(["git", ...args]);
      if (args[0] === "branch" && args[1] === "--show-current")
        return options?.cwd?.startsWith("/fixture/")
          ? options.cwd.slice("/fixture/".length)
          : "";
      if (args[0] === "rev-parse")
        return args[1] === "origin/main" ||
          args[1] === "main" ||
          args[1] === "base"
          ? "base"
          : "reviewed";
      return "";
    },
    tracker: {
      issues: async () => [],
      blocked: async () => false,
      comments: async () => [],
      spec: async () => {
        throw new Error("unused");
      },
      requestReference: (item) =>
        overrides.issues === "files"
          ? { ref: `local issue ${item.number}`, closes: "" }
          : { ref: `#${item.number}`, closes: `Closes #${item.number}\n\n` },
      branch: (number) =>
        `toddler/${overrides.issues === "files" ? "local" : "issue"}-${number}`,
      close: async () => undefined,
    },
    // Waiting moves time on and yields a turn, so a due poll never starves the stage.
    clock: {
      now: () => Date.now() + skew,
      // A cancelled wait (the signal fired meanwhile) leaves the time alone.
      wait: async (ms, signal) => {
        await new Promise((resolve) => setImmediate(resolve));
        if (!signal?.aborted) skew += ms;
      },
    },
    forge: {
      ...(none ? {} : { request: { name: "pull request" } }),
      hasRequest: async (branch: string) => !none && delivered.has(branch),
      base: async (branch = "main") => {
        events.push(["base", branch]);
        return { branch, ref: none ? branch : `origin/${branch}` };
      },
      // NoneForge lands at once; a forge request waits, then auto-merge lands it.
      poll: async ({ branch }) => {
        events.push(["poll", branch]);
        return {
          state: !delivered.has(branch)
            ? "none"
            : overrides.landing === "request"
              ? "landed"
              : "waiting",
        };
      },
      deliver: async (input) => {
        events.push([
          "open",
          input.branch,
          input.sha,
          input.base,
          input.title,
          input.body,
        ]);
        delivered.add(input.branch);
        return none
          ? { state: "landed" }
          : { state: "waiting", url: "https://github.com/example/repo/pull/1" };
      },
      doctorChecks: () => [],
    },
  });
  const read = runner.prompt.bind(runner);
  runner.prompt = async (role) =>
    runner.config.roles[role].prompt
      ? read(role)
      : (shipped[role] ?? read(role));
  stub(runner).impl = async (_job, provider, role) => {
    events.push(["stage", provider, role]);
    return {
      sha: "reviewed",
      stdout: role === "review" ? report() : "Implementation done",
      verification: "",
    };
  };
  runner.readRules = () => runner.config.parentControl;
  return { runner, events, state, quotas };
}
// A fake forge: only deliver and poll are scripted, per job, in order.
export function scripted(
  runner: Runner,
  polls: Record<string, Polled["state"][]>,
  delivered: string[],
) {
  runner.forge.poll = async ({ branch, sha }) => {
    const state = polls[branch]?.shift();
    if (!state) throw new Error(`poll script for ${branch} ran out`);
    return { state } as Polled;
  };
  runner.forge.deliver = async (input) => {
    delivered.push(input.sha);
    return { state: "waiting", url: "https://github.com/example/repo/pull/1" };
  };
}
