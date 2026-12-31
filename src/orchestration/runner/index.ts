// Owns building a run: the pieces of state, the collaborators and the steps, each connected to only the parts it uses, and the handle the session and the CLI use. Leaves the loop to loop.ts, what each step does to its own file, and the Runner class the older callers still use to runner.ts.
import { statfs } from "node:fs/promises";
import { connect, forgeFacts, type Forge } from "../../adapters/forge/index.ts";
import type { Tracker } from "../../adapters/tracker/index.ts";
import {
  resolveParentControl,
  type Config,
  type Role,
} from "../../domain/config/index.ts";
import type { Issue } from "../../domain/issues/index.ts";
import { JobStore, type Job, type State } from "../../domain/jobs/index.ts";
import { runOutcome, type NightLog } from "../../domain/outcome/index.ts";
import type { Quotas } from "../../domain/quota/index.ts";
import type { Ranker } from "../../domain/rankers/index.ts";
import { Timing } from "../../domain/timing/index.ts";
import type { CleanupReport } from "../../infrastructure/sandbox/index.ts";
import {
  command,
  HostError,
  psPids,
  type Command,
  type Pids,
  type Prompt,
} from "../../infrastructure/utils/index.ts";
import type { PlanTiming } from "../estimates/index.ts";
import { Finders, type RoleList } from "../finders/index.ts";
import { Landing } from "../landing/index.ts";
import { PlanningGate, type Planner } from "../planning/index.ts";
import { Scheduler, type Clock, type Reservation } from "../scheduler/index.ts";
import type { SlotWait, StageRunner } from "../stage/index.ts";
import { noteAdults, type AdultNotes } from "./adult-notes.ts";
import {
  createRunBase,
  defaultBranch,
  forgeBase,
  readBaseAgain,
  readFrom,
  type BaseDeps,
  type ReadRules,
} from "./base.ts";
import { budgetedForge, budgetedTracker } from "./budget.ts";
import { candidates, finished, type CandidateDeps } from "./candidates.ts";
import {
  createDisk,
  diskFailure,
  waitForDisk,
  waitForLockDisk,
} from "./disk.ts";
import {
  attend,
  choose,
  createIssueLoop,
  land,
  readQueue,
  start,
  work,
  type AttendDeps,
  type ChooseDeps,
  type LandDeps,
  type ReadQueueDeps,
  type StartDeps,
  type WorkDeps,
} from "./implement-review.ts";
import { workOnce, type IssueDeps } from "./issue.ts";
import {
  endOnFault,
  fill,
  finish,
  getReady,
  recoverPass,
  run,
  startUp,
  startWork,
  takeStock,
  waitOrStop,
  type FillDeps,
  type Steps,
  type Track,
} from "./loop.ts";
import { createOutage, type Account } from "./outage.ts";
import { rolePrompt } from "./prompts.ts";
import {
  recoverDisk,
  retryDisk,
  waitUntilReady,
  type ReadyDeps,
} from "./ready.ts";
import { resume, type ResumeDeps, type Resumption } from "./resume.ts";
import { createSlots } from "./slots.ts";
import { StageCalls } from "./stage-call.ts";
import { createStop, pastDeadline } from "./stop.ts";
import {
  cleanLanded,
  cleanOld as cleanOldLeftovers,
  createCleanup,
  removeLeftovers,
  sweep,
  worktreeOf,
  type SweepDeps,
} from "./sweep.ts";

export { Runner } from "./runner.ts";
export { StageFailure } from "../stage/index.ts";
export {
  loadState,
  saveState,
  type Job,
  type State,
} from "../../domain/jobs/index.ts";

// Stands in when no Stage was given: `toddler plan` and tests that never run a stage.
const unavailable: StageRunner = {
  run: async () => {
    throw new Error("No stage runner configured");
  },
  verify: async () => {
    throw new Error("No stage runner configured");
  },
};

// One no-auth HTTPS request: any HTTP response, an error status included, means the host is reachable.
export const httpsProbe = (host: string) => async (): Promise<boolean> => {
  try {
    await fetch(`https://${host}`, {
      method: "HEAD",
      signal: AbortSignal.timeout(10_000),
    });
    return true;
  } catch {
    return false;
  }
};

export interface RunnerOptions {
  // The finder roles a run asks, in order; default: the built-in roles.
  finderRoles?: RoleList;
  // Whether the forge's host answers; none for forge `none`, which has nothing to probe.
  probe?: () => Promise<boolean>;
  root: string;
  config: Config;
  quotas: Quotas;
  stage?: StageRunner;
  // Waits for a machine session slot so far; the summary lists them.
  slotWaits?: () => SlotWait[];
  // Where waits and cleanup go for the night summary.
  night?: NightLog;
  /** Takes a machine session slot; a stage holds it from before its login renewal until it ends. */
  acquireSlot?: (what: string, signal?: AbortSignal) => Promise<() => void>;
  state: State;
  save: () => void;
  git?: Command;
  gh?: Command;
  /** The account's forge budget shared with other runs. */
  account?: Account;
  ranker?: Ranker;
  tracker?: Tracker;
  forge?: Forge;
  clock?: Clock;
  pids?: Pids;
  freeSpace?: (root: string) => Promise<number>;
  // Free bytes below which no new stage starts (the machine settings' diskFloorGb in a real run).
  diskFloor?: number;
  // Where the timing history goes; none records nothing.
  timingPath?: string;
  // Remove week-old leftovers at the start of a run; off unless set (main turns it on).
  cleanLeftovers?: boolean;
  // Clock time (ms) by which every stage must have ended; set by `--for`.
  deadline?: number;
  // Server mode: quota running out ends the run instead of sleeping.
  server?: boolean;
  // The loops this run holds; none given: every loop the config enables.
  loops?: readonly string[];
  // The planning stage, called once before loops select work.
  planner?: Planner;
  // Estimates and the night forecast handed to the planner as evidence; may fail or be absent.
  planTiming?: () => Promise<PlanTiming>;
  // The week-old leftovers cleanup itself; given, it replaces the one that scans the disk and the live processes.
  cleanOld?: () => Promise<CleanupReport>;
}

export interface RunOptions extends RunnerOptions {
  // Reads the Parent Controls rules committed at a ref; default: from the project's git.
  readRules?: ReadRules;
  // The instructions a stage's prompt starts with; default: the project's own or the bundled ones.
  rolePrompt?: (role: "implementation" | "review") => Promise<Prompt>;
}

// Git on the host: a failure is a host fault that ends the run, except a full disk and merge-base finding no common commit.
const hostGit =
  (git: Command, root: string) =>
  async (args: string[], cwd = root): Promise<string> => {
    try {
      return await git("git", args, { cwd });
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOSPC") throw error;
      if ((error as { code?: unknown }).code === 1 && args[0] === "merge-base")
        throw error;
      throw new HostError((error as Error).message);
    }
  };

const statFree = async (path: string) => {
  const disk = await statfs(path);
  return disk.bavail * disk.bsize;
};

export type Run = ReturnType<typeof createRun>;

// Builds one run and connects its pieces. The session sweeps, waits and stops through the handle before and while `run` goes.
export function createRun({
  root,
  config,
  quotas,
  stage: stages = unavailable,
  slotWaits = () => [],
  night,
  acquireSlot,
  state,
  save,
  git: gitCommand = command,
  gh = command,
  ranker,
  tracker: ownTracker,
  forge: ownForge,
  clock: ownClock,
  pids = psPids,
  probe,
  timingPath,
  cleanLeftovers = false,
  diskFloor = 5_000_000_000,
  deadline,
  server = false,
  loops = config.loops,
  account,
  planner,
  planTiming,
  cleanOld,
  finderRoles,
  freeSpace = statFree,
  readRules = (ref) => resolveParentControl(root, { ref }),
  rolePrompt: promptFor = (role) => rolePrompt({ root, config }, role),
}: RunOptions) {
  // State, one home each.
  const stop = createStop(deadline);
  const slots = createSlots();
  const disk = createDisk();
  const cleanup = createCleanup();
  const loop = createIssueLoop();
  const base = createRunBase();
  const resumption: Resumption = {};
  const adultNotes: AdultNotes = {};
  // Issues the role loops wrote this run, by role, and the time the run sat idle waiting for them.
  const roleWork = { issues: new Map<string, number>(), waitedMs: 0 };
  // Set by the session, to tell a person that an issue needs them.
  const hooks: AttendDeps["hooks"] = {};
  const store = new JobStore(state, save);

  // Collaborators.
  const scheduler = new Scheduler({ config, quotas, ranker, clock: ownClock });
  const { clock } = scheduler;
  const startedAt = clock.now();
  const timing = timingPath
    ? new Timing(timingPath, () => clock.now())
    : undefined;
  const git = hostGit(gitCommand, root);
  const outage = createOutage({
    root,
    forge: config.forge,
    clock,
    stop,
    scheduler,
    gh,
    timing,
    probe,
    account,
  });
  const connected = connect(root, config, gitCommand, gh);
  const rawTracker = ownTracker ?? connected.tracker;
  const rawForge = ownForge ?? connected.forge;
  // A view of the forge and tracker for one loop: its calls share this run's cooldown and rate-limit sleep with every other loop's.
  const budgeted = (): { forge: Forge; tracker: Tracker } => {
    const forge = budgetedForge(outage, rawForge);
    return {
      forge,
      tracker:
        rawTracker === rawForge.tracker
          ? forge.tracker!
          : // A tracker apart from the forge (local files) never reaches GitHub, so it is not charged to the account.
            budgetedTracker(outage, rawTracker, false),
    };
  };
  const { forge, tracker } = budgeted();
  const finderBusy = () => finders.busy;
  const pastDeadlineIn = (minutes: number) =>
    pastDeadline(stop, clock.now(), minutes);
  // Spec and blockers as the tracker knows them; a failed read leaves them out.
  const lineage = async (
    issue: Issue,
  ): Promise<{ spec?: number; blockers?: number[] }> => {
    try {
      return await tracker.lineage(issue);
    } catch {
      return {};
    }
  };

  // Cleaning up, and being ready to start.
  const sweepDeps: SweepDeps = {
    root,
    config,
    gitCommand,
    tracker,
    store,
    slots,
    startedAt,
    finderBusy,
    cleanup,
    outage,
  };
  const sweepNow = (issues?: Issue[]) => sweep(sweepDeps, issues);
  const removeOld = () =>
    removeLeftovers({
      enabled: cleanLeftovers,
      cleanup,
      night,
      cleanOld: cleanOld ?? (() => cleanOldLeftovers({ root, slots })),
    });
  const readyDeps: ReadyDeps = {
    root,
    freeSpace,
    diskFloor,
    clock,
    stop,
    disk,
    cleanup,
    outage,
    sweep: () => sweepNow(),
    removeLeftovers: removeOld,
    onDiskWait: () => night?.note({ wait: "disk floor", what: "low disk" }),
  };
  const ready = (signal?: AbortSignal, poll?: boolean) =>
    waitUntilReady(readyDeps, signal, poll);
  const diskFailed = (error: unknown) => diskFailure(readyDeps, error);
  const recover = (error: unknown) => recoverDisk(readyDeps, error);
  const retry = <T>(action: () => Promise<T>) => retryDisk(readyDeps, action);

  // The stage calls under a reservation, with their login renewals and timing records.
  const stageCalls = new StageCalls({
    stageTimeoutMinutes: config.stageTimeoutMinutes,
    scheduler,
    stages,
    timing,
    stopping: stop.stopping.signal,
    acquireSlot,
    waitUntilReady: ready,
    pastDeadlineIn,
  });
  const stage: StageCalls["run"] = (...args) => stageCalls.run(...args);
  const endStage = (job: Job, outcome: string, reason?: string) =>
    stageCalls.end(job, outcome, reason);

  // The finder sessions: the security, refactoring and testing roles, in the order a run asks them.
  const finders: Finders = new Finders(
    {
      root,
      config,
      state,
      clock,
      scheduler,
      tracker,
      forge,
      stages,
      stopping: stop.stopping.signal,
      get deadline() {
        return stop.deadline;
      },
      loops,
      findingRunId: `${Date.now()}-${Math.random()}`,
      gitCommand,
      save: () => store.save(),
      wrote: (role) =>
        void roleWork.issues.set(role, (roleWork.issues.get(role) ?? 0) + 1),
      sessionEnded: () => {
        slots.workEnded++;
      },
      git,
      pastDeadlineIn,
      read: outage.forgeRead,
      stage,
      endStage,
    },
    finderRoles,
  );
  const landing = new Landing({
    store,
    deliverySignal: stop.forced.signal,
    config,
    clock,
    forge,
    tracker,
    timing,
    git,
    gitCommand,
    verify: async (job, sha, signal) => {
      const result = await stages.verify(job, sha, signal, () => ready(signal));
      if (!result.passed && (await diskFailed(new Error(result.output))))
        throw Object.assign(
          new Error(`ENOSPC during verification: ${result.output}`),
          { code: "ENOSPC" },
        );
      return result;
    },
    disk: () => ready(),
    diskFailure: diskFailed,
    offlineAfter: outage.offlineAfter,
    online: async () => {
      await outage.waitOnline();
      await outage.gate();
    },
    // Forge none has no network to retry: its local errors surface at once.
    failed: forgeFacts[config.forge].local ? undefined : outage.forgeFailed,
    backingOff: outage.backingOff,
    recovered: outage.recovered,
  });
  // The planning gate before selection: its format check, plan and approval.
  const planning: PlanningGate = new PlanningGate({
    config,
    state,
    save: () => store.save(),
    tracker,
    forge,
    scheduler,
    stages: () => stages,
    stopSignal: () => stop.stopping.signal,
    baseBranch: () => base.branch,
    candidates: () => openCandidates(),
    lineage,
    git,
    planner,
    planTiming,
    loops,
    deadline: () => stop.deadline,
    now: () => clock.now(),
  });

  // The base, the backlog and starting from a fresh checkout.
  const baseDeps: BaseDeps = {
    config,
    forge,
    tracker,
    outage,
    base,
    readRules,
  };
  const candidateDeps: CandidateDeps = {
    config,
    forge,
    tracker,
    state,
    persist: (job, changes) => store.persist(job, changes),
    working: slots.working,
    landingJobs: slots.landing,
    landedThisRun: store.landedThisRun,
    get started() {
      return loop.started;
    },
    get sweepPending() {
      return cleanup.sweepPending;
    },
    requested: loop.requested,
    forgeRead: outage.forgeRead,
    guarded: outage.guarded,
    backingOff: outage.backingOff,
    branch: (number) => tracker.branch(number),
    sweep: sweepNow,
    noteAdults: (issues) =>
      noteAdults(
        {
          root,
          config,
          clock,
          tracker,
          timing,
          notes: adultNotes,
          git,
          baseBranch: () => base.branch,
        },
        issues,
      ),
  };
  // Without the issues the format check left malformed or blocked this run; the base may not show the fix yet.
  const openCandidates = async (preview = false): Promise<Issue[]> =>
    planning.withoutHeld(await candidates(candidateDeps, preview));
  const resumeDeps: ResumeDeps = {
    root,
    config,
    store,
    forge,
    tracker,
    outage,
    gitCommand,
    resumption,
    git,
  };

  // The implement-review loop.
  const attendDeps: AttendDeps = {
    store,
    loop,
    stop,
    scheduler,
    outage,
    gitCommand,
    hooks,
    endStage,
    worktreeOf: (branch) => worktreeOf(sweepDeps, branch),
    diskFailure: diskFailed,
    retryDisk: retry,
  };
  const attendIssue = (issue: Issue, job: Job, action: () => Promise<void>) =>
    attend(attendDeps, issue, job, action);
  const issueDeps: IssueDeps = {
    config,
    store,
    scheduler,
    stages,
    tracker,
    timing,
    stopping: stop.stopping.signal,
    retried: loop.retried,
    resumption,
    git,
    base: (key, branch) => forgeBase(baseDeps, key, branch),
    lineage,
    rolePrompt: promptFor,
    stage,
    endStage,
    attend: attendIssue,
    guarded: outage.guarded,
    waitOnline: outage.waitOnline,
    waitUntilReady: ready,
    offlineAfter: outage.offlineAfter,
    waitForDisk: () => waitForDisk(readyDeps),
    diskFailure: diskFailed,
    recoverDisk: recover,
  };
  const workDeps: WorkDeps = {
    workOnce: (...args) => workOnce(issueDeps, ...args),
    diskFailure: diskFailed,
    recoverDisk: recover,
  };
  const workIssue = (
    issue: Issue,
    baseBranch: string,
    baseRef?: string,
    first?: Reservation,
  ) => work(workDeps, issue, baseBranch, baseRef, first);
  const landDeps: LandDeps = {
    store,
    slots,
    stop,
    clock,
    landing,
    attend: attendIssue,
    diskFailure: diskFailed,
    recoverDisk: recover,
  };
  const landIssue = (issue: Issue) => land(landDeps, issue);
  const queueDeps: ReadQueueDeps = {
    planning,
    scheduler,
    loop,
    readFrom: (from) => readFrom(baseDeps, from),
    candidates: openCandidates,
  };
  const chooseDeps: ChooseDeps = {
    scheduler,
    store,
    slots,
    finders,
    loop,
    stop,
    clock,
    stageTimeoutMinutes: config.stageTimeoutMinutes,
    timing,
  };
  const startDeps: StartDeps = {
    slots,
    store,
    stop,
    finished: (number) => finished(candidateDeps, number),
    work: workIssue,
    land: landIssue,
  };
  const fillDeps: FillDeps = {
    loops,
    slots,
    outage,
    forge,
    scheduler,
    finders,
    git,
    waitUntilReady: () => ready(stop.stopping.signal, true),
    readQueue: (from) => readQueue(queueDeps, from),
    choose: (issues) => choose(chooseDeps, issues),
    start: (...args) => start(startDeps, ...args),
  };
  const fillSlots = (baseBranch: string, track: Track) =>
    fill(fillDeps, baseBranch, track);

  // The steps of the loop.
  const steps: Steps = {
    startUp: (baseBranch, swept) =>
      startUp(
        {
          forge: config.forge,
          base,
          loop,
          outage,
          timing,
          planning,
          removeLeftovers: removeOld,
          sweep: () => sweepNow(),
          resume: (from) => resume(resumeDeps, from),
        },
        baseBranch,
        swept,
      ),
    getReady: (baseBranch, progress) =>
      getReady(
        {
          clock,
          stop,
          slots,
          outage,
          landing,
          finders,
          planning,
          forge,
          readFrom: (from) => readFrom(baseDeps, from),
          cleanLanded: () => cleanLanded(sweepDeps),
        },
        baseBranch,
        progress,
      ),
    startWork: (baseBranch, pass, progress) =>
      startWork(
        {
          stop,
          clock,
          slots,
          loops,
          stageTimeoutMinutes: config.stageTimeoutMinutes,
          outage,
          fill: fillSlots,
        },
        baseBranch,
        pass,
        progress,
      ),
    takeStock: (started, pass, progress) =>
      takeStock(
        {
          stop,
          clock,
          slots,
          loop,
          finders,
          outage,
          scheduler,
          stageTimeoutMinutes: config.stageTimeoutMinutes,
          server,
        },
        started,
        pass,
        progress,
      ),
    waitOrStop: (next, pass, progress) =>
      waitOrStop(
        {
          clock,
          stop,
          slots,
          outage,
          scheduler,
          finders,
          timing,
          waitedForRole: (ms) => {
            roleWork.waitedMs += ms;
          },
        },
        next,
        pass,
        progress,
      ),
    recoverPass: (progress, pass) =>
      recoverPass(
        { diskFailure: diskFailed, recoverDisk: recover },
        progress,
        pass,
      ),
    endOnFault: (progress, body) =>
      endOnFault({ stop, scheduler }, progress, body),
    finish: (reason, sleptMs) =>
      finish(
        {
          outage,
          loop,
          timing,
          readBaseAgain: () => readBaseAgain(baseDeps),
        },
        reason,
        sleptMs,
      ),
    outcome: (reason, sleptMs) =>
      runOutcome({
        stop: reason,
        loops,
        sleptMs,
        roleWaitMs: roleWork.waitedMs,
        roleIssues: roleWork.issues,
        offlineMs: outage.offlineMs,
        rateLimitedMs: outage.rateLimitedMs,
        diskLow: disk.low,
        landed: store.landedThisRun,
        quotaHeld: loop.heldIssues,
        slotWaits: slotWaits(),
        providers: config.providers,
        quotas: scheduler.quotas,
        leftovers: cleanup.leftovers,
        resumed: resumption.resumed,
        jobs: Object.values(state.jobs),
        opensRequests: Boolean(forge.request),
        uncommitted: landing.uncommitted,
      }),
  };

  return {
    // The run itself.
    run: (baseBranch: string, swept?: boolean) => run(steps, baseBranch, swept),
    defaultBranch: (plan?: boolean) => defaultBranch(baseDeps, plan),
    // What the session does around it.
    stop,
    hooks,
    pids,
    sweep: sweepNow,
    waitUntilReady: () => ready(),
    waitForLockDisk: () => waitForLockDisk(readyDeps),
    recoverDisk: recover,
    retryDisk: retry,
    // What the CLI reads for a plan.
    candidates: openCandidates,
    lineage,
    // The parts.
    root,
    config,
    loops,
    store,
    scheduler,
    tracker,
    forge,
    stages,
    timing,
    account,
    planning,
    finders,
    landing,
    outage,
    slots,
    disk,
    cleanup,
    loop,
    startedAt,
    // Single steps.
    fill: fillSlots,
    work: workIssue,
    land: landIssue,
    attend: attendIssue,
    stage,
    resume: (baseBranch: string) => resume(resumeDeps, baseBranch),
    budgeted,
  };
}
