// Owns what `toddler run` and `toddler plan` share: reading the flags, the project's state and quota, the run both build and the estimates behind a plan. Leaves each command's own steps to run.ts and plan.ts, and the run loop to runner/index.ts.
import { join } from "node:path";
import { NightLog } from "../../domain/outcome/index.ts";
import { type Config } from "../../domain/config/index.ts";
import { command, type Command } from "../../infrastructure/utils/index.ts";
import { systemMemoryGate } from "../../orchestration/stage/index.ts";
import { SessionCap } from "../../orchestration/stage/index.ts";
import {
  MachineStore,
  loginMode,
  loadMachineSettings,
} from "../../infrastructure/utils/index.ts";
import { StreamQuota } from "../../domain/quota/index.ts";
import {
  Quotas,
  loadSleepConditions,
  sharedUsage,
} from "../../domain/quota/index.ts";
import { selectLoops } from "../../domain/config/index.ts";
import {
  createRun,
  httpsProbe,
  type Run,
  type RunOptions,
} from "../../orchestration/runner/index.ts";
import { forgeFacts } from "../../adapters/forge/index.ts";
import { loadState, saveState } from "../../domain/jobs/index.ts";
import { realClock } from "../../orchestration/scheduler/index.ts";
import { loadRanker } from "../../domain/rankers/index.ts";
import { pooledHistory } from "../../domain/timing/index.ts";
import { planTiming } from "../../orchestration/estimates/index.ts";
import { cachedBacktest } from "../../domain/timing/index.ts";
import { finishedIssues } from "../../domain/timing/index.ts";
import { withCredentialHelper } from "../../adapters/forge/index.ts";
import { pastWorktreeAddsGit } from "../../infrastructure/utils/index.ts";
import { readFlags } from "./flags.ts";

// In server mode git gets the forge token through a credential helper; host mode is untouched. In both, a git command
// that meets a worktree another issue is still adding runs again.
export const serverGit = (config: Config): Command =>
  pastWorktreeAddsGit(
    loginMode() === "server" && !forgeFacts[config.forge].local
      ? withCredentialHelper(command, config.forge)
      : command,
    realClock.wait,
  );

// What both commands read and build before either builds its run. A flag with no name or an unknown loop is refused before the ranker, the stop conditions and the saved state are read.
export async function wire(
  root: string,
  config: Config,
  args: readonly string[],
) {
  const flags = readFlags(args);
  const loops = selectLoops(config.loops, flags.loops);
  const ranker = await loadRanker(root, config);
  const sleepConditions = await loadSleepConditions(root, config);
  const statePath = join(root, ".sandcastle/state.json");
  const state = loadState(statePath, config.repository);
  const machine = new MachineStore();
  const night = new NightLog(machine, root);
  const sessions = new SessionCap({
    store: machine,
    cap: () => loadMachineSettings().sessionCap,
    memory: systemMemoryGate(),
    onStart: (what) => night.note({ session: what }),
    onWait: (what, wait, detail) => night.note({ wait, what, detail }),
  });
  const streams = new StreamQuota(machine);
  const quotas = new Quotas(
    config,
    sharedUsage(machine, undefined, undefined, {
      read: (provider) => night.note({ quotaRead: provider }),
      backoff: () => night.note({ wait: "quota back-off", what: "usage read" }),
    }),
    sleepConditions,
  );
  quotas.stream = streams;
  return {
    root,
    config,
    flags,
    loops,
    ranker,
    state,
    save: () => saveState(statePath, state),
    machine,
    night,
    sessions,
    streams,
    quotas,
    clock: { ...realClock },
    server: loginMode() === "server",
    timingPath: join(root, ".sandcastle/logs/timing.jsonl"),
  };
}
export type Wiring = Awaited<ReturnType<typeof wire>>;

// The clock time `--for` gives every stage to have ended by; none without the flag.
export function deadlineFor({ flags, clock }: Pick<Wiring, "flags" | "clock">) {
  if (flags.forMinutes === undefined) return undefined;
  if (!(flags.forMinutes > 0))
    throw new Error("--for needs a number of minutes above 0");
  return clock.now() + flags.forMinutes * 60_000;
}

// The run of either command, built but not started: what both give it, then the command's own options.
export function runnerFor(
  wired: Wiring,
  own: Pick<
    RunOptions,
    "gh" | "account" | "stage" | "cleanLeftovers" | "deadline" | "planner"
  >,
): Run {
  const { root, config, sessions } = wired;
  const forge = forgeFacts[config.forge];
  const runner = createRun({
    root,
    git: serverGit(config),
    night: wired.night,
    config,
    quotas: wired.quotas,
    slotWaits: () => sessions.waits,
    acquireSlot: (what, signal) => sessions.acquire(what, signal),
    clock: wired.clock,
    probe: forge.local ? undefined : httpsProbe(forge.probeHost()),
    ranker: wired.ranker,
    state: wired.state,
    timingPath: wired.timingPath,
    diskFloor: loadMachineSettings().diskFloorGb * 1_000_000_000,
    server: wired.server,
    loops: wired.loops,
    planTiming: async () => (await timingFor(runner, wired)).timing,
    save: wired.save,
    ...own,
  });
  return runner;
}

// The estimates and night forecast shown by `toddler plan` and handed to the planner.
export async function timingFor(
  runner: Pick<Run, "tracker" | "lineage" | "scheduler" | "candidates">,
  { config, timingPath }: Pick<Wiring, "config" | "timingPath">,
) {
  const open = await runner.tracker.issues();
  const blockedBy = new Map<number, number[]>();
  await Promise.all(
    open.map(async (issue) =>
      blockedBy.set(issue.number, (await runner.lineage(issue)).blockers ?? []),
    ),
  );
  let finished: ReturnType<typeof finishedIssues> = [];
  try {
    finished = finishedIssues(timingPath);
  } catch {
    /* History is optional. */
  }
  const pooled = pooledHistory(timingPath);
  const timing = planTiming({
    scheduler: runner.scheduler,
    issues: open.filter((issue) => !issue.labels.includes(config.adultLabel)),
    blockedBy,
    open: open.map((issue) => issue.number),
    startable: new Set(
      (await runner.candidates(true)).map((issue) => issue.number),
    ),
    finished,
    pooled,
    backtest: await cachedBacktest(finished, pooled, config.parallelLabel),
    parallelLabel: config.parallelLabel,
    provider: config.providers[0],
  });
  return { open, blockedBy, timing };
}
