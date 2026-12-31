import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createRun,
  type Job,
  type Run,
} from "../src/orchestration/runner/index.ts";
import type { AgentInputs } from "../src/orchestration/runner/agents/index.ts";
import type { Terms } from "../src/orchestration/runner/control/index.ts";
import type { RemoteInputs } from "../src/orchestration/runner/outage/index.ts";
import type { ProjectInputs } from "../src/orchestration/runner/project/index.ts";
import type { WorkspaceInputs } from "../src/orchestration/runner/workspace/index.ts";
import type { PlanningInputs } from "../src/orchestration/planning/index.ts";
import {
  Stage,
  type StageRequest,
  type StageResult,
  type StageRunner,
  type Verified,
} from "../src/orchestration/stage/index.ts";
import {
  defaults,
  type Config,
  type Provider,
  type Role,
} from "../src/domain/config/index.ts";
import { JobStore } from "../src/domain/jobs/index.ts";
import type { Reading } from "../src/domain/quota/reading.ts";
import { Quotas } from "../src/domain/quota/index.ts";
import type { Command, Prompt } from "../src/infrastructure/utils/index.ts";
import type { Delivery, Forge } from "../src/adapters/forge/index.ts";
import type { Tracker } from "../src/adapters/tracker/index.ts";
import type { Clock, Scheduler } from "../src/orchestration/scheduler/index.ts";
import { attend } from "../src/orchestration/runner/issues/attend.ts";
import { land } from "../src/orchestration/runner/issues/land.ts";
import {
  createIssueRun,
  type IssueRun,
} from "../src/orchestration/runner/issues/record.ts";
import { work } from "../src/orchestration/runner/issues/work.ts";
import type { RoleList, Track } from "../src/orchestration/finders/index.ts";
import { fill } from "../src/orchestration/runner/loop/start-work.ts";
import { codexAdapter } from "../src/adapters/providers/codex/index.ts";
import { claudeAdapter } from "../src/adapters/providers/claude/index.ts";
import { providerAdapters } from "../src/adapters/providers/index.ts";
import { rolePrompt } from "../src/orchestration/runner/agents/prompts.ts";
import { fakeClock, fakeForge, fakeTracker, report } from "./fakes.ts";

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
const shipped: Partial<Record<Role, Prompt>> = {
  implementation: await rolePrompt({ root: "", config }, "implementation"),
  review: await rolePrompt({ root: "", config }, "review"),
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
export { report };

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
  verify: StageRunner["verify"] = async () => this.verified;
}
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
// the host. The suite's HOME is a scratch folder set once for the whole run (tests/test-env.ts), so no test can touch
// the developer's real ~/.codex, ~/.claude or ~/.agents.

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

// What a test hands the fixture: fakes and a run's inputs, all side by side; fixture() sorts them into the run's groups. A seam given as an object is merged into its default fake,
// so a test scripts only the methods it needs. `sandcastle` (with `providers`) makes the run use a real Stage over
// that sandbox module; `stage` replaces the stage outright.
export interface Seams extends Partial<
  Omit<ProjectInputs, "root" | "config" | "git" | "clock"> &
    Omit<Terms, "loops"> &
    Omit<RemoteInputs, "tracker" | "forge"> &
    WorkspaceInputs &
    Omit<AgentInputs, "quotas" | "stage"> &
    PlanningInputs
> {
  loops?: readonly string[];
  finderRoles?: RoleList;
  root?: string;
  state?: { repository: string; jobs: Record<number, Job> };
  // A real Quotas is used as it is; a plain object is merged into the default fake.
  quotas?: Record<string, unknown> | Quotas;
  // Set before the run starts: failed forge calls are retried, as they are once a run begins, and the scheduler's own answers.
  retrying?: boolean;
  scheduler?: {
    nextPollAt?: () => number | undefined;
    poll?: () => Promise<void>;
    // Wraps the scheduler's run: receives the original and returns the replacement.
    run?: (run: Scheduler["run"]) => Scheduler["run"];
  };
  // Wraps the run's landing.land the same way.
  landing?: {
    land?: (land: Run["landing"]["land"]) => Run["landing"]["land"];
  };
  // The state save the run calls after each change; a test checks or fails it.
  save?: () => void;
  stage?: StageRunner;
  sandcastle?: unknown;
  providers?: Record<string, unknown>;
  // A whole fake or real seam object; each default is the shared fake for its seam.
  tracker?: Tracker;
  forge?: Forge;
  clock?: Clock;
  // Wraps the default git fake: a test answers some commands and hands the rest to `next`.
  git?: (next: Command) => Command;
}

// The handles a test reads and scripts after the fixture is built: each fake is the object the runner calls.
export function fixture(overrides: Partial<Config> = {}, seams: Seams = {}) {
  const { root = scratchRoot() } = seams;
  const cfg: Config = { ...config, ...overrides };
  const none = cfg.forge === "none";
  const local = cfg.issues === "files";
  const events: string[][] = [];
  const state = seams.state ?? { repository: config.repository, jobs: {} };
  const fakeQuotas = {
    available: (_name: Provider) => true,
    refresh: async () => {},
    stop: () => {},
    reading: (_name: Provider) => usage(50),
    sleeps: (_name: Provider): ReturnType<Quotas["sleeps"]> => [],
    retryAt: (_name: Provider): number | undefined => undefined,
    loginSleeps: () => [],
    now: () => Date.now(),
  };
  // A real Quotas keeps its methods; a plain object is merged into the fake.
  const quotas: typeof fakeQuotas =
    seams.quotas instanceof Quotas
      ? (seams.quotas as unknown as typeof fakeQuotas)
      : { ...fakeQuotas, ...seams.quotas };
  // Run scenarios never read the host's real login.
  for (const adapter of Object.values(providerAdapters))
    adapter.loginLeft = async () => undefined;
  const clock = seams.clock ?? fakeClock();
  const tracker = seams.tracker ?? fakeTracker(local);
  const forge =
    seams.forge ?? fakeForge(events, { none, landing: cfg.landing });
  const defaultGit: Command = async (_file, args = [], options) => {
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
  };
  const git = seams.git ? seams.git(defaultGit) : defaultGit;
  const fakeStage = new FakeStage();
  const stage: StageRunner =
    seams.stage ??
    (seams.sandcastle !== undefined
      ? realStageOver({
          sandcastle: seams.sandcastle,
          providers: seams.providers,
          config: cfg,
          root,
          git,
          clock,
        })
      : fakeStage);
  const runner = createRun({
    project: {
      root,
      config: cfg,
      git,
      clock,
      timingPath: seams.timingPath,
      night: seams.night,
      readRules: seams.readRules ?? (() => cfg.parentControl),
    },
    store: new JobStore(state, seams.save ?? (() => {})),
    terms: {
      loops: seams.loops,
      deadline: seams.deadline,
      server: seams.server,
    },
    remote: {
      tracker,
      forge,
      probe: seams.probe,
      account: seams.account,
      gh: seams.gh,
    },
    host: {
      freeSpace: seams.freeSpace ?? (async () => 10_000_000_000),
      diskFloor: seams.diskFloor,
      cleanLeftovers: seams.cleanLeftovers,
      cleanOld: seams.cleanOld,
    },
    agents: {
      quotas: fake(quotas),
      ranker: seams.ranker,
      stage,
      acquireSlot: seams.acquireSlot,
      slotWaits: seams.slotWaits,
      rolePrompt:
        seams.rolePrompt ??
        (async (role) =>
          (cfg.roles[role].prompt ? undefined : shipped[role]) ??
          rolePrompt({ root, config: cfg }, role)),
    },
    planning: { planner: seams.planner, planTiming: seams.planTiming },
    finders: seams.finderRoles,
  });
  const { scheduler } = runner.agents;
  fakeStage.impl = async (_job, provider, role) => {
    events.push(["stage", provider, role]);
    return {
      sha: "reviewed",
      stdout: role === "review" ? report() : "Implementation done",
      verification: "",
    };
  };
  if (seams.retrying) runner.outage.begin();
  if (seams.scheduler?.nextPollAt)
    scheduler.nextPollAt = seams.scheduler.nextPollAt;
  if (seams.scheduler?.poll) scheduler.poll = seams.scheduler.poll;
  if (seams.scheduler?.run)
    scheduler.run = seams.scheduler.run(scheduler.run.bind(scheduler));
  if (seams.landing?.land) {
    const land = runner.landing.land.bind(runner.landing);
    runner.landing.land = seams.landing.land(land);
  }
  return {
    runner,
    events,
    state,
    quotas,
    tracker,
    forge,
    clock,
    stage,
    fakeStage,
    root,
    account: seams.account,
    // Stops the run as an interrupt does: waits end at once.
    interrupt: () => runner.control.stop(),
  };
}

// Single steps, for a test that drives one on a run's own parts instead of running the whole loop.
export const fillSlots = (runner: Run, baseBranch: string, track: Track) =>
  fill(runner, baseBranch, track);
// The steps of one issue share a record for as long as the run lives, apart from the one the run's own loop keeps.
const records = new WeakMap<Run, IssueRun>();
export function issueRun(runner: Run): IssueRun {
  let record = records.get(runner);
  if (!record) records.set(runner, (record = createIssueRun(runner)));
  return record;
}
type Rest<T> = T extends (run: IssueRun, ...rest: infer R) => unknown
  ? R
  : never;
export const workIssue = (runner: Run, ...rest: Rest<typeof work>) =>
  work(issueRun(runner), ...rest);
export const landIssue = (runner: Run, ...rest: Rest<typeof land>) =>
  land(issueRun(runner), ...rest);
export const attendIssue = (runner: Run, ...rest: Rest<typeof attend>) =>
  attend(issueRun(runner), ...rest);

// A real Stage over a fake sandcastle, on the run's own config, root, git and clock.
function realStageOver({
  sandcastle,
  providers,
  config: cfg,
  root,
  git,
  clock,
}: {
  sandcastle: unknown;
  providers?: Record<string, unknown>;
  config: Config;
  root: string;
  git: Command;
  clock: Clock;
}): StageRunner {
  limits.clear();
  return new Stage({
    sandcastle: bareExec(sandcastle),
    sandboxProvider: fake({}),
    config: cfg,
    root,
    git,
    providers: (providers ?? {
      codex: codexAdapter(async () => ""),
      claude: claudeAdapter(async () => ""),
    }) as never,
    sweep: async () => [],
    clock: {
      now: () => clock.now(),
      // A command or stage limit only passes when a test says so, with elapse().
      wait: (ms, signal) =>
        ms >= cfg.commandTimeoutMinutes * 60_000
          ? new Promise<void>((resolve) => {
              const due = { ms, resolve };
              limits.add(due);
              signal?.addEventListener("abort", () => {
                limits.delete(due);
                resolve();
              });
            })
          : clock.wait(ms, signal),
    },
  });
}

// A fake forge: only deliver and poll are scripted, per job, in order.
export function scripted(
  forge: {
    poll: (job: {
      branch: string;
      sha: string;
      base: string;
      pr?: string;
    }) => Promise<unknown>;
    deliver: (input: Delivery) => Promise<unknown>;
  },
  polls: Record<string, string[]>,
  delivered: string[],
) {
  forge.poll = async ({ branch }) => {
    const state = polls[branch]?.shift();
    if (!state) throw new Error(`poll script for ${branch} ran out`);
    return { state };
  };
  forge.deliver = async (input) => {
    delivered.push(input.sha);
    return { state: "waiting", url: "https://github.com/example/repo/pull/1" };
  };
}

/** Yields to the event loop once, so queued work runs. */
export const turn = () => new Promise((resolve) => setImmediate(resolve));

/** Yields until `check` holds, failing after a thousand turns. */
export async function until(check: () => boolean) {
  for (let i = 0; !check(); i++) {
    assert.ok(i < 1000, "condition never held");
    await turn();
  }
}
