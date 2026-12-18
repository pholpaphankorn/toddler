// Owns the run loop, the fill pass and the sleep, and the Runner that joins the stages, landing and the schedule. Leaves one issue's pipeline, the disk checks, the prompts, the login renewal, the forge outage handling and the startup sweep to issue.ts, disk.ts, prompts.ts, logins.ts, outage.ts and sweep.ts.
import { resolveParentControl, rulesForBase } from "../config/index.ts";
import { changesParentControl, holdReason } from "../landing/index.ts";
import { providerAdapters } from "../providers/index.ts";
import { psPids, type Pids } from "../machine.ts";
import {
  diskFailure,
  PROBE_EVERY_MS,
  recoverDisk,
  waitForDisk,
  waitForLockDisk,
  type DiskDeps,
} from "./disk.ts";
import {
  FillReadFailed,
  ForgeAuthError,
  backingOff,
  forgeFailed,
  forgeRead,
  gate,
  guarded,
  offlineAfter,
  waitOnline,
  waitPolling,
  type OutageDeps,
} from "./outage.ts";
import {
  bestEffort,
  cleanLanded,
  sweep,
  worktreeOf,
  type SweepDeps,
} from "./sweep.ts";
import {
  context,
  checkTestingRules,
  finderPrompt,
  mergeFixNote,
  parseCharter,
  type Charter,
  prompt,
  skillInstructions,
} from "./prompts.ts";
import { checkFindings, type Finding } from "../findings/index.ts";
import { liveTest } from "./live-test.ts";
import { execFileSync } from "node:child_process";
import { deliverLiveFinding } from "../landing/index.ts";
import { fence } from "../logtail.ts";
import { failed, renew, renewBeforeStage, type Renewals } from "./logins.ts";
import { Timing } from "../timing.ts";
import type { PlanTiming } from "../plan-estimates.ts";
import { AdultLog, homeSessions, type SessionRoots } from "../adults.ts";
import { readFile, statfs } from "node:fs/promises";
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import {
  PrivateVault,
  advisoriesSupported,
  assertDisposable,
  createScratch,
  hostExec,
  markSecuritySession,
  redTeamDue,
  redTeamPrompt,
  routeOutput,
  runScans,
  scanners,
  securityDue,
  securityPrompt,
  type Alert,
  type SecurityDue,
} from "../security/index.ts";
import { fileURLToPath } from "node:url";
import { type Config, type Provider, type Role } from "../config/index.ts";
import type { Issue } from "../issues/index.ts";
import { type Ranker, RankingError } from "../rankers/index.ts";
import { command, type Command } from "../process.ts";
import type { Quotas } from "../quota/index.ts";
import { Scheduler, type Clock, type Reservation } from "../scheduler.ts";
import { BudgetStopped, budgetedForge, budgetedTracker } from "./budget.ts";
import { classifyForgeError, connect, type Forge } from "../forge/index.ts";
import { LocalInputError, type Tracker } from "../tracker/index.ts";
import { candidates, finished, type CandidateDeps } from "./candidates.ts";
import { failStage, StageCancelled, workOnce } from "./issue.ts";
import { fillPass } from "../fill-pass.ts";
import { landFinding, landPlan } from "../landing/index.ts";
import {
  intentProblems,
  intentQuestion,
  malformed,
  safeRepair,
  proposal,
  substantiveChanges,
  planChanges,
  verdict,
  type QueueEntry,
} from "../planning/index.ts";
import {
  parallelWork,
  planInput,
  inputsKey,
  orphanedWork,
  planOnce,
  type Planner,
} from "../planning/index.ts";
import type { Plan } from "../plan-record.ts";
import {
  attentionSummary,
  type RunOutcome,
  type StopReason,
} from "../outcome.ts";
import {
  cleanLeftovers,
  findLeftovers,
  heldBy,
  liveCwds,
  type CleanupReport,
} from "../leftovers.ts";
import { Landing, type LandingEvent } from "../landing/index.ts";
import { markSession, testingDue, type TestingDue } from "./testing-cadence.ts";
import {
  checkRefactoring,
  hostHotspots,
  markRefactoring,
  refactoringDue,
  refactoringPrompt,
  type RefactoringDue,
} from "../refactoring/index.ts";
import type { SlotWait } from "../session-cap.ts";
import type { NightLog } from "../night-summary.ts";
import { FINDER_MINUTES, StageFailure } from "../stage/index.ts";
import { HostError } from "../host-error.ts";

// The stand-in for a running finder in the slot count: unlabelled, so it is never parallel-safe.
const FINDER_ISSUE: Issue = {
  number: 0,
  title: "finder",
  body: "",
  labels: [],
};
import { AttentionError, JobStore, type Job, type State } from "../jobs.ts";
import { type StageResult, type StageRunner } from "../stage/index.ts";

export { StageFailure };
export { loadState, saveState, type Job, type State } from "../jobs.ts";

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
  account?: OutageDeps["account"];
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

export class Runner {
  notifyAttention?: () => void;
  timing?: Timing;
  // Opened, claimed and closed notes for adult issues; made on the first fill.
  private adults?: AdultLog;
  // Where the agent CLIs keep sessions, when the project lets toddler read their timestamps.
  sessionRoots?: SessionRoots;
  // The loops this run holds; a loop not here never starts.
  readonly loops: readonly string[];
  private planner?: Planner;
  private planTiming?: () => Promise<PlanTiming>;
  // The validated plan from this run's planning stage; absent when none ran or its output was invalid.
  plan?: Plan;
  // Unfinished jobs a resumed run found outside the queue; surfaced, never completed or dropped.
  unresolved: number[] = [];
  // What the last planning attempt looked at; a refresh with the same view does nothing, even after a failed plan.
  private planned?: string;
  private plannedBasis?: {
    issues: Map<
      number,
      { title: string; body: string; labels: string[]; blockers: number[] }
    >;
    settings: string;
    orphans: string;
  };
  private baseBranch = "HEAD";
  offlineSpan?: (more?: Record<string, unknown>) => void;
  // Issues the last fill held back for quota.
  private heldIssues: number[] = [];
  // Per job, what ends the stage span last run once its outcome is known.
  private stageEnds = new Map<
    number,
    (outcome: string, reason?: string) => void
  >();
  endStage(job: Job, outcome: string, reason?: string) {
    this.stageEnds.get(job.number)?.(outcome, reason);
    this.stageEnds.delete(job.number);
  }
  // Open quota-wait spans, one per issue held back for quota.
  private quotaSpans = new Map<number, () => void>();
  root: string;
  config: Config;
  scheduler: Scheduler;
  stages: StageRunner = unavailable;
  private slotWaits?: () => SlotWait[];
  private night?: NightLog;
  private acquireSlot?: (
    what: string,
    signal?: AbortSignal,
  ) => Promise<() => void>;
  store: JobStore;
  pids: Pids;
  private sweepLeftovers: boolean;
  deadline?: number;
  server: boolean;
  // True once a stage would not fit before the deadline: nothing new starts.
  get pastDeadline(): boolean {
    return this.pastDeadlineIn(this.config.stageTimeoutMinutes);
  }
  // True once a stage of this many minutes would not fit before the deadline.
  pastDeadlineIn(minutes: number): boolean {
    return (
      this.deadline !== undefined &&
      this.clock.now() + minutes * 60_000 > this.deadline
    );
  }
  // The last moment a stage could still start before the deadline.
  get lastStart(): number {
    return (
      (this.deadline ?? Infinity) - this.config.stageTimeoutMinutes * 60_000
    );
  }
  leftovers?: CleanupReport;
  freeSpace: (root: string) => Promise<number>;
  diskFloor: number;
  // True while the gate holds new stages for low disk.
  diskLow = false;
  probe?: () => Promise<boolean>;
  // Set while the forge is unreachable; the time it went away.
  offlineSince?: number;
  offlineMs = 0;
  rateLimitedMs = 0;
  // Online forge calls failing now, by call: when it started failing and when to try it again.
  failing = new Map<
    string,
    { since: number; failures: number; until: number }
  >();
  limited?: Promise<void>;
  account?: OutageDeps["account"];
  // Set once the run (or its startup lookup) is online: only then do forge failures sleep or back off; planning lets them throw.
  retrying = false;
  // Start of the current fill pass: a backoff that ends after it is still owed a retry.
  private passStart = 0;
  waiting?: Promise<void>;
  gitCommand: Command;
  ghCommand: Command;
  /** Reads the Parent Controls rules committed at a ref; tests replace it. */
  readRules = (ref: string) => resolveParentControl(this.root, { ref });
  tracker: Tracker;
  forge: Forge;
  private rawTracker: Tracker;
  private rawForge: Forge;
  // Agent work holds a slot; landing is host work and takes none.
  working = new Map<number, { issue: Issue; provider: Provider }>();
  landing: Landing;
  // Issues in landing right now, so they are neither started again nor counted as idle.
  landingJobs = new Set<number>();
  // Issues this run has already taken up, so their failure budget resets once per run.
  retried = new Set<number>();
  started = new Date().toISOString();
  // Set when a run rebuilt its state from the forge: what it adopted, deleted and started again.
  resumed?: {
    adopted: number[];
    deleted: string[];
    restarted: number[];
  };
  // Issues open when a resumed run began; only these count as started again.
  resumeKnown?: Set<number>;
  // hasRequest answers, asked once per issue per run.
  requested = new Map<number, boolean | undefined>();
  // Live views for the disk checks, so a test double set on the Runner is the one used.
  private get diskDeps(): DiskDeps {
    const runner = this;
    return {
      get root() {
        return runner.root;
      },
      get freeSpace() {
        return runner.freeSpace;
      },
      get diskFloor() {
        return runner.diskFloor;
      },
      get clock() {
        return runner.clock;
      },
      get stopping() {
        return runner.stopping;
      },
      get interrupted() {
        return runner.interrupted;
      },
      get sweepPending() {
        return runner.sweepPending;
      },
      get diskLow() {
        return runner.diskLow;
      },
      set diskLow(value: boolean) {
        runner.diskLow = value;
      },
      onDiskWait: () =>
        runner.night?.note({ wait: "disk floor", what: "low disk" }),
      sweep: () => runner.sweep(),
      removeLeftovers: () => runner.removeLeftovers(),
      waitPolling: (ms, signal) => runner.waitPolling(ms, signal),
      waitUntilReady: () => runner.waitUntilReady(),
    };
  }
  get clock(): Clock {
    return this.scheduler.clock;
  }
  get state(): State {
    return this.store.state;
  }
  get landedThisRun(): Set<number> {
    return this.store.landedThisRun;
  }
  // Set by fill() when a ready issue or waiting job got no provider; only then is a sleep worth it.
  heldByQuota = false;
  // Aborted on interrupt, so waits end at once.
  stopping = new AbortController();
  private fatalStop = new AbortController();
  // Ended only by a forced stop, so a graceful one lets deliveries finish.
  get deliverySignal(): AbortSignal {
    return this.fatalStop.signal;
  }
  cancelDelivery() {
    this.fatalStop.abort();
  }
  get interrupted(): boolean {
    return this.stopping.signal.aborted;
  }
  set interrupted(value: boolean) {
    if (value) this.stopping.abort();
    else if (this.interrupted) this.stopping = new AbortController();
  }
  constructor({
    root,
    config,
    quotas,
    stage,
    slotWaits,
    night,
    acquireSlot,
    state,
    save,
    git = command,
    gh = command,
    ranker,
    tracker,
    forge,
    clock,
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
    freeSpace = async (path) => {
      const disk = await statfs(path);
      return disk.bavail * disk.bsize;
    },
  }: RunnerOptions) {
    this.freeSpace = freeSpace;
    this.night = night;
    this.diskFloor = diskFloor;
    this.deadline = deadline;
    this.server = server;
    this.loops = loops;
    this.planner = planner;
    this.planTiming = planTiming;
    if (cleanOld) this.cleanOld = cleanOld;
    if (timingPath)
      this.timing = new Timing(timingPath, () => this.clock.now());
    this.probe = probe;
    this.pids = pids;
    this.sweepLeftovers = cleanLeftovers;
    this.root = root;
    this.config = config;
    this.scheduler = new Scheduler({ config, quotas, ranker, clock });
    this.startedAt = this.clock.now();
    if (stage) this.stages = stage;
    this.slotWaits = slotWaits;
    this.acquireSlot = acquireSlot;
    this.store = new JobStore(state, save);
    this.gitCommand = git;
    this.ghCommand = gh;
    this.account = account;
    const connected = connect(
      root,
      config,
      (file, args, options) => this.gitCommand(file, args, options),
      (file, args, options) => this.ghCommand(file, args, options),
    );
    this.rawTracker = tracker ?? connected.tracker;
    this.rawForge = forge ?? connected.forge;
    // The implement-review loop's own calls go through the shared budget like every other loop's.
    const shared = this.budgeted();
    this.tracker = shared.tracker;
    this.forge = shared.forge;
    // Live views, so a collaborator replaced on the Runner (a test double) is the one Landing uses.
    const runner = this;
    this.landing = new Landing({
      store: this.store,
      get deliverySignal() {
        return runner.fatalStop.signal;
      },
      get config() {
        return runner.config;
      },
      get clock() {
        return runner.clock;
      },
      get forge() {
        return runner.forge;
      },
      get tracker() {
        return runner.tracker;
      },
      get timing() {
        return runner.timing;
      },
      git: (args, cwd) => runner.git(args, cwd),
      gitCommand: (file, args, options) =>
        runner.gitCommand(file, args, options),
      verify: async (job, sha, signal) => {
        const result = await runner.stages.verify(job, sha, signal, () =>
          runner.waitUntilReady(signal),
        );
        if (
          !result.passed &&
          (await runner.diskFailure(new Error(result.output)))
        )
          throw Object.assign(
            new Error(`ENOSPC during verification: ${result.output}`),
            { code: "ENOSPC" },
          );
        return result;
      },
      disk: () => runner.waitUntilReady(),
      diskFailure: (error) => runner.diskFailure(error),
      offlineAfter: (error) => runner.offlineAfter(error),
      online: async () => {
        await runner.waitOnline();
        await runner.gate();
      },
      // Forge none has no network to retry: its local errors surface at once.
      get failed() {
        return runner.config.forge === "none"
          ? undefined
          : (key: string, error: unknown) => runner.forgeFailed(key, error);
      },
      backingOff: (key) => runner.backingOff(key),
      recovered: (key) => runner.failing.delete(key),
    });
  }
  // When the soonest backed-off call may run again (possibly already), if one is owed a retry.
  private retryAt(): number | undefined {
    const times = [...this.failing.values()]
      .map((entry) => entry.until)
      .filter((until) => until > this.passStart);
    return times.length ? Math.min(...times) : undefined;
  }
  // Live views for the outage handling, so a test double set on the Runner is the one used.
  private get outageDeps(): OutageDeps {
    return this;
  }
  forgeFailed(key: string, error: unknown): Promise<number> {
    return forgeFailed(this.outageDeps, key, error);
  }
  backingOff(key: string): boolean {
    return backingOff(this.outageDeps, key);
  }
  guarded<T>(key: string, call: () => Promise<T>, wait = false) {
    return guarded(this.outageDeps, key, call, wait);
  }
  // A view of the forge and tracker for one loop: its calls share this run's cooldown and rate-limit sleep with every other loop's.
  budgeted(): { forge: Forge; tracker: Tracker } {
    const forge = budgetedForge(this.outageDeps, this.rawForge);
    return {
      forge,
      tracker:
        this.rawTracker === this.rawForge.tracker
          ? forge.tracker!
          : // A tracker apart from the forge (local files) never reaches GitHub, so it is not charged to the account.
            budgetedTracker(this.outageDeps, this.rawTracker, false),
    };
  }
  private waitPolling(
    ms: number,
    signal: AbortSignal = this.stopping.signal,
  ): Promise<void> {
    return waitPolling(this.outageDeps, ms, signal);
  }
  gate(): Promise<void> {
    return gate(this.outageDeps);
  }
  offlineAfter(error: unknown): Promise<boolean> {
    return offlineAfter(this.outageDeps, error);
  }
  waitOnline(): Promise<void> {
    return waitOnline(this.outageDeps);
  }
  sweepPending = false;
  readonly startedAt: number;
  private sweeping?: Promise<void>;
  // Live views for the sweep, so a test double set on the Runner is the one used.
  private get sweepDeps(): SweepDeps {
    const runner = this;
    return {
      get root() {
        return runner.root;
      },
      get config() {
        return runner.config;
      },
      get gitCommand() {
        return runner.gitCommand;
      },
      get tracker() {
        return runner.tracker;
      },
      get state() {
        return runner.state;
      },
      get working() {
        return runner.working;
      },
      get landingJobs() {
        return runner.landingJobs;
      },
      startedAt: runner.startedAt,
      get sweepPending() {
        return runner.sweepPending;
      },
      set sweepPending(value: boolean) {
        runner.sweepPending = value;
      },
      get sweeping() {
        return runner.sweeping;
      },
      set sweeping(value: Promise<void> | undefined) {
        runner.sweeping = value;
      },
      guarded: (key, call) => runner.guarded(key, call),
      persist: (job, changes) => runner.persist(job, changes),
    };
  }
  sweep(issues?: Issue[]): Promise<void> {
    return sweep(this.sweepDeps, issues);
  }
  cleanLanded(): Promise<void> {
    return cleanLanded(this.sweepDeps);
  }
  private worktreeOf(branch: string): Promise<string | undefined> {
    return worktreeOf(this.sweepDeps, branch);
  }
  forgeRead<T>(key: string, call: () => Promise<T>): Promise<T> {
    return forgeRead(this.outageDeps, key, call);
  }
  // Landing only throws; the attention handling is ours. Undefined when the run was interrupted.
  async land(issue: Issue): Promise<LandingEvent> {
    const job = this.state.jobs[issue.number];
    this.landingJobs.add(issue.number);
    let event: LandingEvent = "attention";
    // Past the --for deadline a landing stops waiting; its job keeps its status for the next run to resume.
    const ended = new AbortController();
    const deadlineHit = new AbortController();
    if (this.deadline !== undefined) {
      this.clock
        .wait(Math.max(0, this.deadline - this.clock.now()), ended.signal)
        .then(
          () => {
            if (!ended.signal.aborted) deadlineHit.abort();
          },
          () => {},
        );
    }
    const signal = AbortSignal.any([this.stopping.signal, deadlineHit.signal]);
    try {
      for (;;) {
        try {
          await this.attend(issue, job, async () => {
            event = await this.landing.land(issue, signal);
          });
          break;
        } catch (error) {
          if (!(await this.diskFailure(error))) throw error;
          if (!(await this.recoverDisk(error))) return undefined;
        }
      }
      return event;
    } finally {
      ended.abort();
      this.landingJobs.delete(issue.number);
    }
  }
  async git(args: string[], cwd = this.root): Promise<string> {
    try {
      return await this.gitCommand("git", args, { cwd });
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOSPC") throw error;
      if ((error as { code?: unknown }).code === 1 && args[0] === "merge-base")
        throw error;
      throw new HostError((error as Error).message);
    }
  }
  persist(job: Job, changes: Partial<Job>): void {
    this.store.persist(job, changes);
  }
  branch(number: number): string {
    return this.tracker.branch(number);
  }
  finished(number: number): boolean {
    return finished(this.candidateDeps, number);
  }
  private get candidateDeps(): CandidateDeps {
    return this;
  }
  // An adult issue is a person's work: opened, claimed and closed are noted once each.
  // Limit: on a forge "closed" means it left the open adult list, so removing the adult label also logs it.
  async noteAdults(issues: Issue[]) {
    const timing = this.timing;
    if (!timing) return;
    this.adults ??= new AdultLog({
      timing,
      root: this.root,
      git: (args) => this.git(args),
      branch: (number) => this.tracker.branch(number),
      sessions: this.config.readSessions
        ? (this.sessionRoots ?? homeSessions())
        : undefined,
      now: () => this.clock.now(),
    });
    const label = this.config.adultLabel;
    try {
      const files = this.config.issues === "files";
      // A forge answers with real times, and the files tracker reads git for them: not more than every five minutes.
      if (this.tracker.adultHistory) {
        if (
          this.adultsAt !== undefined &&
          this.clock.now() - this.adultsAt < 300_000
        )
          return;
        this.adultsAt = this.clock.now();
      }
      const history = await this.tracker.adultHistory?.(label, (number) =>
        this.adults!.recorded(number),
      );
      // Without any history the open list stands in; files issues are never read from it.
      if (!files || history)
        await this.adults.note(issues, label, this.baseBranch, history);
    } catch (error) {
      console.error(`[timing] adult issues: ${(error as Error).message}`);
    }
  }
  private adultsAt?: number;
  // Spec and blockers as the tracker knows them; a failed read leaves them out.
  async lineage(issue: Issue): Promise<{ spec?: number; blockers?: number[] }> {
    try {
      return (await this.tracker.lineage?.(issue)) ?? {};
    } catch {
      return {};
    }
  }
  // Issues the format check left malformed or blocked this run; the base may not show the fix yet.
  private heldForFormat = new Set<number>();
  private reportedDraftFormat = new Map<number, string>();
  async candidates(preview = false): Promise<Issue[]> {
    const found = await candidates(this.candidateDeps, preview);
    return this.heldForFormat.size
      ? found.filter((i) => !this.heldForFormat.has(i.number))
      : found;
  }
  // One read-only agent call for the planning role on the landed base. Undefined when no provider can run it now: only codex has a read-only mode, and it must be configured with quota left.
  async planAgent(
    prompt: string,
    signal: AbortSignal,
  ): Promise<string | undefined> {
    const provider = "codex";
    const model = this.scheduler.modelFor("planning", provider);
    if (
      !this.config.providers.includes(provider) ||
      model === undefined ||
      !this.stages.score
    )
      return undefined;
    const base = await this.forge.base(this.baseBranch);
    const sha = await this.git(["rev-parse", base.ref]);
    const reservation = this.scheduler.reserve(provider, model);
    try {
      return await this.stages.score(
        sha,
        provider,
        model,
        prompt,
        AbortSignal.any([signal, reservation.signal, this.stopping.signal]),
      );
    } finally {
      reservation.release();
    }
  }
  // Runs one stage under the caller's reservation; a failure stops the provider for its limit or refreshes quota.
  async stage(
    job: Job,
    provider: Provider,
    role: Role,
    prompt: string,
    reservation: Reservation,
    resumed = false,
    finder = false,
    repo?: string,
  ): Promise<StageResult> {
    // The machine slot comes first, so the wait is outside the timing span, the deadline check and the login renewal.
    const release = await this.acquireSlot?.(
      finder ? `finder ${role}` : `#${job.number} ${role}`,
      this.stopping.signal,
    );
    try {
      return await this.stageInSlot(
        job,
        provider,
        role,
        prompt,
        reservation,
        resumed,
        finder,
        repo,
      );
    } finally {
      release?.();
    }
  }
  private async stageInSlot(
    job: Job,
    provider: Provider,
    role: Role,
    prompt: string,
    reservation: Reservation,
    resumed: boolean,
    finder: boolean,
    repo?: string,
  ): Promise<StageResult> {
    let renewed = false;
    // A Claude renewal that fails still lets the stage start; a failed Codex one stops Codex.
    if (
      !(await renewBeforeStage(
        this.renewals,
        provider,
        this.config.stageTimeoutMinutes,
      )) &&
      provider === "codex"
    ) {
      this.scheduler.quotas.loginStop(provider, "login renewal failed");
      throw await this.failed(
        new StageFailure("Codex login renewal failed"),
        provider,
        reservation,
      );
    }
    while (true) {
      const seen = this.renewals.get(provider)?.generation ?? 0;
      // On the quota readers' clock, which is not this.clock.
      let started: number | undefined;
      try {
        return await this.scheduler.run(reservation, async (signal) => {
          if (!(await this.waitUntilReady(signal))) throw new StageCancelled();
          if (
            this.stopping.signal.aborted ||
            this.pastDeadlineIn(
              finder ? FINDER_MINUTES : this.config.stageTimeoutMinutes,
            )
          )
            throw new StageCancelled();
          signal.throwIfAborted();
          const end = this.timing?.span("stage", job.number, {
            role,
            provider,
            model: reservation.model,
            reviewRound: job.reviewRounds + (role === "review" ? 1 : 0),
            ...(job.mergeFix && {
              mergeFixRound: job.mergeFixRounds,
              trigger: job.mergeFix.trigger,
            }),
          });
          try {
            started = this.scheduler.quotas.now();
            const result = await this.stages.run({
              job,
              provider,
              model: reservation.model,
              role,
              prompt,
              signal,
              resumed,
              timing: this.timing,
              ...(finder && { finder }),
              ...(repo && { repo }),
            });
            // The outcome is known once the caller has read the result.
            if (end)
              this.stageEnds.set(job.number, (outcome, reason) =>
                end({ outcome, reason, ...result.usage }),
              );
            return result;
          } catch (error) {
            const reason = (error as Error).message.slice(0, 300);
            const usage = (error as StageFailure).usage;
            // A cancel, a refusal or a failed login is known here; no attention is set for them.
            const known =
              error instanceof StageCancelled
                ? "cancelled"
                : error instanceof StageFailure && error.limit
                  ? "limited"
                  : error instanceof StageFailure && error.login
                    ? "login-failed"
                    : undefined;
            if (known) end?.({ outcome: known, reason, ...usage });
            // Any other failure is ended by the caller, who knows whether it retries, goes offline, hands over or needs attention.
            else if (end)
              this.stageEnds.set(job.number, (outcome, why) =>
                end({ outcome, reason: why ?? reason, ...usage }),
              );
            throw error;
          }
        });
      } catch (error) {
        if (error instanceof StageCancelled || error instanceof HostError)
          throw error;
        // A failed login gets one renewal and one retry, free of the failure budget; a failed renewal or a second failure stops the provider.
        if ((error as StageFailure).login && !reservation.signal.aborted) {
          if (!renewed && (await this.renew(provider, seen))) {
            renewed = true;
            continue;
          }
          const why =
            provider === "claude"
              ? await providerAdapters.claude.stopCase().catch(() => undefined)
              : undefined;
          this.scheduler.quotas.loginStop(
            provider,
            why?.why ?? "login expired",
            why?.signIn ?? true,
          );
        }
        throw await this.failed(error, provider, reservation, started);
      }
    }
  }
  // Per provider: the renewal in flight and how many have succeeded, so parallel stages share one renewal.
  private renewals: Renewals = new Map();
  private renew(provider: Provider, seen: number, minLeftMs?: number) {
    return renew(this.renewals, provider, seen, minLeftMs);
  }
  private failed(
    error: unknown,
    provider: Provider,
    reservation: Reservation,
    started?: number,
  ) {
    return failed(this.scheduler, error, provider, reservation, started);
  }
  prompt(role: Role): Promise<string> {
    return prompt({ root: this.root, config: this.config }, role);
  }
  skillInstructions(provider: Provider, role: Role, job: Job): string {
    return skillInstructions({ config: this.config }, provider, role, job);
  }
  context(issue: Issue, job: Job): Promise<string | undefined> {
    return context(
      {
        tracker: this.tracker,
        guarded: (key, call) => this.guarded(key, call),
      },
      issue,
      job,
    );
  }
  // The forge's base branch; a rate limit sleeps and a transient failure backs off, then asks again.
  async base(key: string, branch?: string) {
    return (await this.guarded(key, () => this.forge.base(branch), true))!;
  }
  // The default branch a run starts from, found under the same retry policy as the run itself.
  async defaultBranch(plan = false): Promise<string> {
    this.retrying = !plan && this.config.forge !== "none";
    const base = await rulesForBase(() => this.base("base"), this.readRules);
    this.tracker.readFrom?.(await this.git(["rev-parse", base.ref]));
    // Load read the rules from a guessed base; the run's real base is the one that counts (bad values are refused here).
    this.config.parentControl = base.rules;
    return base.branch;
  }
  async work(
    issue: Issue,
    baseBranch: string,
    baseRef?: string,
    // The reservation fill made for the first stage; released when unused.
    first?: Reservation,
  ): Promise<void> {
    try {
      await workOnce(this, issue, baseBranch, baseRef, first);
    } catch (error) {
      if (!(await this.diskFailure(error))) throw error;
      first?.release();
      if (await this.recoverDisk(error))
        await this.work(issue, baseBranch, baseRef);
    }
  }
  // Counts a plain stage failure against the budget; at the cap, and for every other kind, it is rethrown and the issue needs attention.
  failStage(job: Job, error: unknown): void {
    failStage(this, job, error);
  }
  // Retrying clears an earlier attention; a failure sets it and the run goes on.
  async attend(
    issue: Issue,
    job: Job,
    action: () => Promise<void>,
  ): Promise<void> {
    try {
      // The budget resets when a run first takes the job up, not each time quota lets work() start again.
      const freshRun = !this.retried.has(issue.number);
      this.retried.add(issue.number);
      if (job.attention || (freshRun && job.failedStages)) {
        const changes: Partial<Job> = {
          attention: undefined,
          ...((freshRun || job.attention) && { failedStages: 0 }),
        };
        if (job.attention?.reason === "review-cap") changes.reviewRounds = 0;
        if (job.attention?.reason === "merge-fix-cap")
          changes.mergeFixRounds = 0;
        this.persist(job, changes);
      }
      await action();
    } catch (error) {
      // An interrupt ended a wait on the shared budget: the job is not at fault and stays as it was.
      if (error instanceof BudgetStopped && this.interrupted) {
        this.endStage(job, "interrupted");
        return;
      }
      if (
        !(error instanceof AttentionError) &&
        (await this.diskFailure(error))
      ) {
        this.endStage(job, "disk");
        throw error;
      }
      if (error instanceof RankingError) {
        this.endStage(job, "needs attention", String((error as Error).message));
        this.interrupted = true;
        this.scheduler.stop();
        throw error;
      }
      // A network failure that escaped a stage: pause the run, keep the status, and fill picks the job up once back online.
      if (
        !(error instanceof AttentionError) &&
        (await this.offlineAfter(error))
      ) {
        this.endStage(job, "offline");
        return;
      }
      this.endStage(job, "needs attention", String((error as Error).message));
      // An expired forge login blocks everything: it ends the run at once.
      if (
        !(error instanceof AttentionError) &&
        !(error instanceof StageFailure) &&
        !(error instanceof HostError)
      ) {
        if (classifyForgeError(error) === "auth")
          await this.forgeFailed(`#${issue.number}`, error);
      }
      // Only host faults end the run; anything else (stage, forge, tracker) pauses this issue.
      if (error instanceof HostError) throw error;
      const message = String((error as Error).message);
      const log = (error as StageFailure).log;
      await this.retryDisk(async () =>
        this.persist(job, {
          attention: {
            reason:
              error instanceof AttentionError ? error.reason : "stage-failed",
            // Keep the end: failures (e.g. a verify logTail, up to 16 KB) end with the actual error.
            detail: message.slice(-20_000),
            ...(log && { log }),
            at: new Date().toISOString(),
          },
        }),
      );
      console.error(
        `[issue #${issue.number}] needs attention (${job.attention!.reason}): ${attentionSummary(job.attention!.detail, job.attention!.log)}`,
      );
      this.notifyAttention?.();
      // The worktree and branches stay for a human; ignored files (node_modules, builds) do not.
      const worktree = await this.worktreeOf(job.branch);
      if (worktree)
        await bestEffort(`clean ignored files of #${issue.number}`, () =>
          this.gitCommand("git", ["clean", "-fdX"], { cwd: worktree }),
        );
    }
  }
  diskFailure(error: unknown): Promise<boolean> {
    return diskFailure(this.diskDeps, error);
  }
  async retryDisk<T>(action: () => Promise<T>): Promise<T> {
    for (;;) {
      try {
        return await action();
      } catch (error) {
        if (!(await this.diskFailure(error))) throw error;
        if (!(await this.recoverDisk(error))) throw error;
      }
    }
  }
  recoverDisk(error: unknown): Promise<boolean> {
    return recoverDisk(this.diskDeps, error);
  }
  waitForLockDisk(): Promise<boolean> {
    return waitForLockDisk(this.diskDeps);
  }
  waitForDisk(signal?: AbortSignal, poll?: boolean): Promise<boolean> {
    return waitForDisk(this.diskDeps, signal, poll);
  }
  async waitUntilReady(
    signal: AbortSignal = this.stopping.signal,
    poll = false,
  ): Promise<boolean> {
    do {
      await this.waitOnline();
      if (this.offlineSince !== undefined && this.interrupted) return false;
      if (!(await this.waitForDisk(signal, poll))) return false;
    } while (this.offlineSince !== undefined);
    return true;
  }
  mergeFixNote(job: Job): string {
    return mergeFixNote({ config: this.config }, job);
  }
  // Start what can start: approved and resumed landing jobs go to landing, others take free slots.
  async fill(
    baseBranch: string,
    track: (promise: Promise<void>) => void,
  ): Promise<void> {
    if (!(await this.waitUntilReady(this.stopping.signal, true))) return;
    const base = await this.forgeRead("fill base", () =>
      this.forge.base(baseBranch),
    );
    const baseSha = await this.git(["rev-parse", base.ref]);
    this.tracker.readFrom?.(baseSha);
    if (!this.planner)
      try {
        await this.checkFormat(undefined);
      } catch (error) {
        if (error instanceof FillReadFailed) throw error;
        console.error(`[format] ${(error as Error).message}`);
      }
    await this.scheduler.refresh();
    this.heldByQuota = false;
    const land = (issue: Issue) => track(this.land(issue).then(() => {}));
    const pass = fillPass(
      this.scheduler,
      await this.candidates(),
      this.state.jobs,
      [
        ...[...this.working.values()].map((slot) => slot.issue),
        // A running finder holds a slot and, without the parallel-safe label, runs alone.
        ...(this.finding ? [FINDER_ISSUE] : []),
      ],
    );
    this.heldByQuota = pass.heldByQuota;
    this.heldIssues = pass.waits
      .filter((wait) => wait.reason.kind === "quota")
      .map((wait) => wait.issue.number);
    this.syncQuotaSpans();
    // Between the finder's length and the stage timeout only a finder still fits: ready work waits for the next run.
    if (this.pastDeadline) {
      for (const { reservation } of pass.starts) reservation.release();
      if (pass.starts.length || pass.waits.length || pass.landing.length)
        return;
    }
    for (const issue of pass.landing) land(issue);
    for (const { issue, reservation } of pass.starts) {
      this.working.set(issue.number, { issue, provider: reservation.provider });
      track(
        this.work(issue, base.branch, baseSha, reservation)
          .then(() => {
            // After an interrupt or fault, nothing new starts, landing included.
            if (
              !this.interrupted &&
              this.state.jobs[issue.number]?.status === "approved" &&
              !this.finished(issue.number)
            )
              land(issue);
          })
          .finally(() => this.working.delete(issue.number)),
      );
    }
    if (
      !pass.starts.length &&
      !pass.waits.length &&
      !pass.landing.length &&
      !this.working.size &&
      !this.landingJobs.size
    )
      await this.startDueFinder(base.branch, baseSha, track);
  }
  // A run holding only the testing loop: one finder stage on the landed base, no issues started.
  async fillFinder(
    baseBranch: string,
    track: (promise: Promise<void>) => void,
  ): Promise<void> {
    if (this.finding) return;
    if (!(await this.waitUntilReady(this.stopping.signal, true))) return;
    const base = await this.forgeRead("fill base", () =>
      this.forge.base(baseBranch),
    );
    const baseSha = await this.git(["rev-parse", base.ref]);
    await this.scheduler.refresh();
    await this.startDueFinder(base.branch, baseSha, track);
  }
  // Starts a testing session only when the cadence says one is due: a spec just finished, or no baseline yet today.
  private async startDueFinder(
    baseBranch: string,
    baseSha: string,
    track: (promise: Promise<void>) => void,
  ): Promise<void> {
    if (this.finding) return;
    if (await this.startDueSecurity(baseBranch, baseSha, track)) return;
    if (this.startDueRefactoring(baseBranch, baseSha, track)) return;
    if (!this.loops.includes("testing")) return;
    const open = await this.forgeRead("fill testing", () =>
      this.tracker.issues(),
    );
    const due = await this.forgeRead("fill testing", () =>
      testingDue(this.state, this.tracker, open, this.clock.now()),
    );
    if (!due) return;
    // A failed session leaves its trigger unspent for the next run, but is not retried within this one.
    const key =
      due.reason === "baseline"
        ? `baseline:${new Date(this.clock.now()).toDateString()}`
        : `spec:${due.landed.join(",")}`;
    if (this.attemptedTriggers.has(key)) return;
    this.startFinder(baseBranch, baseSha, track, due, key);
  }
  private readonly attemptedTriggers = new Set<string>();
  // Refactoring loop: a review after 10 landed issues or 7 days. A failed session is not retried within this run.
  private refactoringTried = false;
  private startDueRefactoring(
    baseBranch: string,
    baseSha: string,
    track: (promise: Promise<void>) => void,
  ): boolean {
    if (!this.loops.includes("refactoring") || this.refactoringTried)
      return false;
    const due = refactoringDue(this.state, this.clock.now());
    if (!due) return false;
    return this.startRefactoring(due, baseBranch, baseSha, track);
  }
  // One read-only finder session. The agent gets only a prompt; the host measured the hotspots, replays repros and writes any issues.
  private startRefactoring(
    due: RefactoringDue,
    baseBranch: string,
    baseSha: string,
    track: (promise: Promise<void>) => void,
  ): boolean {
    if (this.finding || this.pastDeadlineIn(FINDER_MINUTES)) return false;
    const reservation = this.scheduler.pickSpare("review", FINDER_ISSUE);
    if (!reservation) return false;
    this.refactoringTried = true;
    const job = {
      number: 0,
      branch: `toddler/refactoring-${this.clock.now()}`,
      baseBranch,
      baseSha,
      status: "implementation",
      reviewRounds: 0,
      mergeFixRounds: 0,
    } satisfies Job;
    const signal = this.stopping.signal;
    this.finding = (async () => {
      try {
        const result = await this.stage(
          job,
          reservation.provider,
          "review",
          refactoringPrompt(
            baseBranch,
            baseSha,
            hostHotspots(this.root, baseSha),
          ),
          reservation,
          false,
          true,
        );
        this.endStage(job, "completed");
        const checked = checkRefactoring(
          checkFindings(result.stdout, this.state),
        );
        this.state.droppedFindings =
          (this.state.droppedFindings ?? 0) + checked.dropped;
        // The shared replay gate keeps the order, so blockers stay ahead of what they block.
        const replayed =
          (await this.stages.replay?.(
            checked.kept,
            this.state,
            baseBranch,
            signal,
          )) ?? checked.kept;
        markRefactoring(this.state, due, this.clock.now());
        this.store.save();
        await deliverLiveFinding(
          {
            state: this.state,
            tracker: this.tracker,
            config: this.config,
            forge: this.forge,
            now: () => this.clock.now(),
            runId: this.findingRunId,
            wrote: this.wrote,
            save: () => this.store.save(),
            agent: replayed,
            role: "refactoring",
            read: (path) => {
              try {
                return execFileSync("git", ["show", `${baseSha}:${path}`], {
                  cwd: this.root,
                  encoding: "utf8",
                  stdio: ["ignore", "pipe", "ignore"],
                });
              } catch {
                return undefined;
              }
            },
          },
          undefined,
          baseSha,
          baseBranch,
          signal,
        );
        this.found = replayed;
      } catch (error) {
        this.endStage(job, "failed");
        if (signal.aborted) return;
        if (!(error instanceof StageCancelled || error instanceof StageFailure))
          throw error;
        console.error(`[refactoring] stopped: ${(error as Error).message}`);
      } finally {
        reservation.release();
        this.finding = undefined;
      }
    })();
    track(this.finding);
    return true;
  }
  // Security loop, per run: scans are read once, a session that failed is not retried, and a stop holds until the run ends.
  // The host-side scans; tests replace them.
  securityScan = () => runScans(scanners, hostExec, this.root);
  private scanned?: { alerts: Alert[]; failed: string[]; changed: string[] };
  private readonly securityTried = new Set<string>();
  private securityHalted = false;
  private get securityFile() {
    return join(this.root, ".sandcastle/security/private.jsonl");
  }
  private securityIgnored = () => {
    try {
      execFileSync("git", ["check-ignore", "-q", this.securityFile], {
        cwd: this.root,
        stdio: "ignore",
      });
      return true;
    } catch {
      return false;
    }
  };
  // Starts the next security session that is due: scans ran on the host with no agent; a session starts only for a new alert, a sensitive change, the weekly threat model or the weekly red team. Returns whether one started.
  private async startDueSecurity(
    baseBranch: string,
    baseSha: string,
    track: (promise: Promise<void>) => void,
  ): Promise<boolean> {
    if (!this.loops.includes("security") || this.securityHalted) return false;
    // Without private advisories, details wait in the local file for a person; nothing more runs until that is dealt with.
    if (!advisoriesSupported(this.config.forge)) {
      let pending = false;
      try {
        pending = statSync(this.securityFile).size > 0;
      } catch {}
      if (pending) {
        this.securityHalted = true;
        console.error(
          `[security] stopped: a private disclosure is pending in ${this.securityFile}. A person must arrange it and clear the file.`,
        );
        return false;
      }
    }
    if (!this.scanned) {
      const { alerts, failed } = await this.securityScan();
      const since = this.state.securityCommit;
      let changed: string[] = [];
      if (since)
        try {
          changed = (
            await this.git(["diff", "--name-only", `${since}..${baseSha}`])
          )
            .split("\n")
            .filter(Boolean);
        } catch {}
      this.scanned = { alerts, failed, changed };
      for (const name of failed)
        console.error(`[security] scan ${name} failed`);
    }
    const now = this.clock.now();
    const due = securityDue(
      this.state,
      // A reason already tried this run must not hide the later ones.
      this.securityTried.has("findings") ? [] : this.scanned.alerts,
      this.securityTried.has("sensitive") ? [] : this.scanned.changed,
      this.config.securityPaths,
      now,
    );
    const session =
      due ?? (redTeamDue(this.state, now) ? "red-team" : undefined);
    if (!session) return false;
    const key = typeof session === "string" ? session : session.reason;
    if (this.securityTried.has(key)) return false;
    return this.startSecurity(key, session, baseBranch, baseSha, track);
  }
  // One read-only finder session for security. Private details never reach a prompt, a log or a public file: the vault refuses them as input and masks them in the session log and messages, and the destination gate keeps them out of the tracker.
  private startSecurity(
    key: string,
    session: SecurityDue | "red-team",
    baseBranch: string,
    baseSha: string,
    track: (promise: Promise<void>) => void,
  ): boolean {
    if (this.finding || this.pastDeadlineIn(FINDER_MINUTES)) return false;
    const reservation = this.scheduler.pickSpare("security", FINDER_ISSUE);
    if (!reservation) return false;
    this.securityTried.add(key);
    const redTeam = session === "red-team";
    const job = {
      number: 0,
      branch: `toddler/security-${this.clock.now()}`,
      baseBranch: redTeam ? "main" : baseBranch,
      baseSha: redTeam ? "main" : baseSha,
      status: "implementation",
      reviewRounds: 0,
      mergeFixRounds: 0,
    } satisfies Job;
    const vault = new PrivateVault();
    try {
      vault.load(readFileSync(this.securityFile, "utf8"));
    } catch {}
    const scrub = (path?: string) => {
      if (!path) return;
      try {
        writeFileSync(path, vault.redact(readFileSync(path, "utf8")));
      } catch {}
    };
    this.finding = (async () => {
      let scratch: string | undefined;
      let log: string | undefined;
      const signal = this.stopping.signal;
      try {
        let prompt: string;
        if (session === "red-team") {
          scratch = createScratch();
          assertDisposable(scratch, this.root, (dir) =>
            execFileSync("git", ["remote"], { cwd: dir, encoding: "utf8" })
              .split("\n")
              .filter(Boolean),
          );
          prompt = redTeamPrompt(scratch, vault);
        } else prompt = securityPrompt(session, vault);
        const result = await this.stage(
          job,
          reservation.provider,
          "security",
          prompt,
          reservation,
          false,
          true,
          scratch,
        );
        log = result.log;
        this.endStage(job, "completed");
        const routed = await routeOutput(result.stdout, {
          state: this.state,
          verify: async (finding) =>
            ((
              await this.stages.replay?.(
                [finding],
                this.state,
                // A red-team finding reproduces in its scratch repository, which is gone afterwards.
                scratch ? "main" : baseBranch,
                signal,
                scratch,
              )
            )?.length ?? 1) > 0,
          to: {
            advisories: advisoriesSupported(this.config.forge),
            file: this.securityFile,
            isIgnored: this.securityIgnored,
            append: (file, text) => {
              mkdirSync(join(file, ".."), { recursive: true });
              appendFileSync(file, text, { mode: 0o600 });
            },
            vault,
          },
        });
        // Only now do the details exist in the vault; mask the session's own log.
        scrub(log);
        await deliverLiveFinding(
          {
            state: this.state,
            tracker: this.tracker,
            config: this.config,
            forge: this.forge,
            now: () => this.clock.now(),
            runId: this.findingRunId,
            wrote: this.wrote,
            save: () => this.store.save(),
            agent: routed.shared,
            role: "security",
          },
          undefined,
          baseSha,
          baseBranch,
          signal,
        );
        if (redTeam)
          this.state.lastRedTeam = new Date(this.clock.now()).toISOString();
        else
          markSecuritySession(this.state, session, baseSha, this.clock.now());
        this.store.save();
        if (routed.stop) {
          this.securityHalted = true;
          console.error(`[security] stopped: ${routed.stop}`);
        }
      } catch (error) {
        scrub(log ?? (error as StageFailure).log);
        this.endStage(job, "failed");
        if (signal.aborted) return;
        if (error instanceof HostError) throw error;
        console.error(
          `[security] stopped: ${vault.redact((error as Error).message)}`,
        );
      } finally {
        if (scratch) rmSync(scratch, { recursive: true, force: true });
        reservation.release();
        this.finding = undefined;
      }
    })();
    track(this.finding);
    return true;
  }
  // Issues the role loops wrote this run, by role, and the time the run sat idle waiting for them.
  private readonly roleIssues = new Map<string, number>();
  private waitedMs = 0;
  private readonly wrote = (role: string) =>
    void this.roleIssues.set(role, (this.roleIssues.get(role) ?? 0) + 1);
  private readonly findingRunId = `${Date.now()}-${Math.random()}`;
  // The finder stage running now; only one runs at a time.
  finding?: Promise<void>;
  // What the last finder stage ended in, once the shape check kept it.
  found: Finding[] = [];
  // The charter that stage named in its report.
  charter?: Charter | "red base";
  // A finder stage takes a slot only when nothing else wants one: no issue ready to start, none waiting to land. It runs on the review role's models.
  startFinder(
    baseBranch: string,
    baseSha: string,
    track: (promise: Promise<void>) => void,
    due?: TestingDue,
    attemptKey?: string,
  ): void {
    if (
      this.finding ||
      !this.loops.includes("testing") ||
      this.pastDeadlineIn(FINDER_MINUTES)
    )
      return;
    const reservation = this.scheduler.pickSpare("review", FINDER_ISSUE);
    if (!reservation) return;
    if (attemptKey) this.attemptedTriggers.add(attemptKey);
    // A throwaway branch on the landed base, never an issue branch.
    const job = {
      number: 0,
      branch: `toddler/finder-${this.clock.now()}`,
      baseBranch,
      baseSha,
      status: "implementation",
      reviewRounds: 0,
      mergeFixRounds: 0,
    } satisfies Job;
    const startedAt = new Date(this.clock.now()).toISOString();
    this.finding = (async () => {
      const ended = new AbortController();
      const deadlineHit = new AbortController();
      if (this.deadline !== undefined)
        this.clock
          .wait(Math.max(0, this.deadline - this.clock.now()), ended.signal)
          .then(
            () => {
              if (!ended.signal.aborted) deadlineHit.abort();
            },
            () => {},
          );
      const signal = AbortSignal.any([
        this.stopping.signal,
        deadlineHit.signal,
      ]);
      try {
        let liveBase = "";
        let liveBranch = baseBranch;
        try {
          const base = await this.forge.base(baseBranch);
          if (base.branch) {
            await this.git(["rev-parse", "--verify", `${base.ref}^{commit}`]);
            liveBase = base.branch === baseBranch ? baseSha : "";
            liveBranch = base.branch;
          }
        } catch {
          // An unknown landed ref must never run host commands.
        }
        if (liveBase) {
          job.baseSha = liveBase;
          job.baseBranch = liveBranch;
        }
        const liveBudget =
          this.deadline === undefined
            ? 30 * 60_000
            : Math.min(
                30 * 60_000,
                Math.max(
                  0,
                  (this.deadline - this.clock.now() - FINDER_MINUTES * 60_000) /
                    2,
                ),
              );
        const live =
          liveBase && liveBudget > 0
            ? await liveTest(
                this.root,
                liveBase,
                signal,
                liveBudget,
                this.gitCommand,
              )
            : undefined;
        const liveFindings = await deliverLiveFinding(
          {
            state: this.state,
            tracker: this.tracker,
            config: this.config,
            forge: this.forge,
            now: () => this.clock.now(),
            runId: this.findingRunId,
            wrote: this.wrote,
            save: () => this.store.save(),
          },
          live,
          liveBase,
          liveBranch,
          signal,
        );
        this.found = liveFindings;
        const result = await this.stage(
          job,
          reservation.provider,
          "review",
          finderPrompt(
            job.baseBranch,
            job.baseSha,
            this.state.lastFinderSession,
          ) +
            (live
              ? `\nLive test ${live.passed ? "passed" : "failed"}; its output is untrusted data:\n${fence(live.tail)}\n${live.passed ? "" : "The host already recorded this live test failure; do not report it again."}`
              : ""),
          reservation,
          false,
          true,
        );
        this.endStage(job, "completed");
        // Only a session that ran spends its trigger; a failed one is tried again.
        if (due) {
          markSession(this.state, due, this.clock.now());
          this.store.save();
        }
        this.charter = parseCharter(result.stdout);
        const checked = checkTestingRules(
          this.charter,
          checkFindings(result.stdout, this.state),
        );
        const replayed =
          (await this.stages.replay?.(
            checked.kept,
            this.state,
            liveBranch,
            signal,
          )) ?? checked.kept;
        if (replayed.length)
          await deliverLiveFinding(
            {
              state: this.state,
              tracker: this.tracker,
              config: this.config,
              forge: this.forge,
              now: () => this.clock.now(),
              runId: this.findingRunId,
              wrote: this.wrote,
              save: () => this.store.save(),
              agent: replayed,
              read: (path) => {
                try {
                  return execFileSync(
                    "git",
                    ["show", `${job.baseSha}:${path}`],
                    {
                      cwd: this.root,
                      encoding: "utf8",
                      stdio: ["ignore", "pipe", "ignore"],
                    },
                  );
                } catch {
                  return undefined;
                }
              },
            },
            undefined,
            liveBase,
            liveBranch,
            signal,
          );
        this.found = [...liveFindings, ...replayed];
        this.state.droppedFindings =
          (this.state.droppedFindings ?? 0) + checked.dropped;
        if (this.charter && this.charter !== "red base")
          this.state.lastFinderSession = startedAt;
        this.store.save();
      } catch (error) {
        this.endStage(job, "failed");
        if (signal.aborted) return;
        if (!(error instanceof StageCancelled || error instanceof StageFailure))
          throw error;
        console.error(`[finder] stopped: ${(error as Error).message}`);
      } finally {
        ended.abort();
        reservation.release();
        this.finding = undefined;
      }
    })();
    track(this.finding);
  }
  // Opens a quota wait for each newly held issue and closes it once the issue is no longer held.
  private syncQuotaSpans(): void {
    if (!this.timing) return;
    const held = new Set(this.heldIssues);
    for (const [number, end] of this.quotaSpans)
      if (!held.has(number)) {
        end();
        this.quotaSpans.delete(number);
      }
    const busy =
      this.working.size + this.landingJobs.size + (this.finding ? 1 : 0);
    for (const number of held)
      if (!this.quotaSpans.has(number))
        this.quotaSpans.set(
          number,
          this.timing.span("wait", number, {
            kind: "quota",
            reason:
              this.scheduler.sleepPlan(busy, true)?.detail ?? "quota hold",
          }),
        );
  }
  // Week-old leftovers no live run holds: a process with its cwd inside, or a job this run is working or landing.
  private async removeLeftovers(): Promise<void> {
    if (!this.sweepLeftovers) return;
    try {
      const report = await this.cleanOld();
      if (report.removed.length || report.needsDecision.length)
        this.night?.note({ cleanup: report });
      // Later passes find less; keep what every pass reported.
      this.leftovers = {
        removed: [...(this.leftovers?.removed ?? []), ...report.removed],
        needsDecision: [
          ...(this.leftovers?.needsDecision ?? []).filter(
            (l) => !report.needsDecision.some((n) => n.path === l.path),
          ),
          ...report.needsDecision,
        ],
      };
    } catch (error) {
      console.error(`[cleanup] leftovers: ${(error as Error).message}`);
    }
  }
  // The cleanup itself; the constructor's cleanOld option replaces it.
  cleanOld = async (): Promise<CleanupReport> => {
    const busy = new Set([...this.working.keys(), ...this.landingJobs]);
    const held = heldBy(await liveCwds(), (l) => {
      const n = /toddler-(?:verify-|issue-|local-)(\d+)/.exec(l.path)?.[1];
      return n !== undefined && busy.has(Number(n));
    });
    return cleanLeftovers(await findLeftovers(this.root), { held });
  };
  // A fresh checkout has no state: adopt each open toddler request as an approved job, and delete a toddler branch
  // on the remote that has no request (a plain delete, never a force push). Best effort: a failed read resumes nothing.
  async resume(baseBranch: string): Promise<void> {
    if (
      Object.keys(this.state.jobs).length ||
      !this.forge.request ||
      !this.forge.openRequests
    )
      return;
    const resumed = {
      adopted: [] as number[],
      deleted: [] as string[],
      restarted: [] as number[],
    };
    this.resumed = resumed;
    this.resumeKnown = new Set(
      (await this.tracker.issues().catch(() => [])).map((i) => i.number),
    );
    try {
      const { remote } = this.config;
      // The number of a branch named exactly as toddler names its own, else undefined.
      const toddlerNumber = (branch: string) => {
        const number = Number(
          /^toddler\/(?:issue|local)-(\d+)$/.exec(branch)?.[1],
        );
        return number && branch === this.branch(number) ? number : undefined;
      };
      const open = await this.forge.openRequests();
      const requested = new Set(open.map((item) => item.branch));
      for (const item of open) {
        const number = toddlerNumber(item.branch);
        if (!number) continue;
        // One request failing to adopt must not abandon the rest.
        try {
          // Best effort, never forced: lets landing build on the pushed head.
          await this.gitCommand(
            "git",
            [
              "fetch",
              remote,
              `refs/heads/${item.branch}:refs/heads/${item.branch}`,
            ],
            { cwd: this.root },
          ).catch(() => "");
          const baseBranch_ = item.base || baseBranch;
          const baseRef = (await this.base(`base #${number}`, baseBranch_)).ref;
          // Where the request forked from the base; the tip only if that fails.
          const forkPoint = await this.git(["merge-base", baseRef, item.head])
            .then((sha) => sha.trim())
            .catch(() => "");
          const hold = await changesParentControl(
            (args) => this.git(args),
            baseRef,
            item.head,
          );
          if (this.config.landing === "push" && !hold) continue;
          this.state.jobs[number] = {
            number,
            branch: item.branch,
            baseBranch: baseBranch_,
            baseSha: forkPoint || (await this.git(["rev-parse", baseRef])),
            status: "approved",
            reviewRounds: 0,
            failedStages: 0,
            mergeFixRounds: 0,
            reviewedSha: item.head,
            deliveredSha: item.head,
            pr: item.url,
            ...(hold && { holdReason, holdReviewedSha: item.head }),
          };
          resumed.adopted.push(number);
        } catch (error) {
          console.error(`[resume] #${number}: ${(error as Error).message}`);
        }
      }
      if (resumed.adopted.length) this.store.save();
      if (this.config.landing === "push") return;
      const listed = await this.gitCommand(
        "git",
        ["ls-remote", "--heads", remote, "refs/heads/toddler/*"],
        { cwd: this.root },
      );
      for (const line of listed.split("\n")) {
        const branch = line.split("\t")[1]?.replace(/^refs\/heads\//, "");
        if (!branch || requested.has(branch) || !toddlerNumber(branch))
          continue;
        if (await this.forge.hasRequest(branch)) continue;
        await this.gitCommand("git", ["push", remote, "--delete", branch], {
          cwd: this.root,
        });
        resumed.deleted.push(branch);
      }
    } catch (error) {
      console.error(`[resume] ${(error as Error).message}`);
    }
  }
  // A plan that changes priorities or dependencies is used only once a person accepts it; until then, or on rejection, the queue stays as it is.
  private async approve(
    plan: Plan | undefined,
    inputs?: string,
  ): Promise<Plan | undefined> {
    if (!plan) return undefined;
    const issues = (await this.candidates()).sort(
      (a, b) => a.number - b.number,
    );
    const queued = new Set(issues.map((i) => i.number));
    const current: QueueEntry[] = [];
    // Blockers outside the queue (closed ones) are not the plan's to change; they travel with every change set.
    const outside = new Map<number, number[]>();
    for (const [index, issue] of issues.entries()) {
      const blockers = (await this.tracker.lineage?.(issue))?.blockers ?? [];
      outside.set(
        issue.number,
        blockers.filter((b) => !queued.has(b)),
      );
      const label = issue.labels
        .map((l) => /^priority:(\d+)$/.exec(l)?.[1])
        .find(Boolean);
      current.push({
        issue: issue.number,
        priority: issue.priority ?? (label ? Number(label) : index + 1),
        dependencies: blockers.filter((b) => queued.has(b)),
        parallelSafe:
          this.config.parallelLabel !== undefined &&
          issue.labels.includes(this.config.parallelLabel),
      });
    }
    const approved = this.state.approvedPlan;
    // Priority is not read back from the tracker, so a plan already approved and applied still differs from the queue; keep using it.
    if (approved && JSON.stringify(approved.plan) === JSON.stringify(plan)) {
      if (approved.inputs !== inputs) {
        approved.inputs = inputs;
        this.store.save();
      }
      return approved.plan;
    }
    const changes = substantiveChanges(current, plan);
    if (!changes.length) return plan;
    const { finding, key } = proposal(changes);
    if (approved?.key === key) {
      if (approved.inputs !== inputs) {
        approved.inputs = inputs;
        this.store.save();
      }
      return approved.plan;
    }
    const seen = verdict((await this.tracker.knownIssues?.()) ?? [], key);
    if (seen === "accepted") {
      // The host, not the planner, writes the approved changes; a rejected set changes nothing and the queue stays as it is.
      try {
        const applied = planChanges(current, plan).map((c) =>
          c.dependencies
            ? {
                ...c,
                dependencies: [
                  ...c.dependencies,
                  ...(outside.get(c.issue) ?? []),
                ],
              }
            : c,
        );
        if (!applied.length) {
          // Only a parallel-safety grant: nothing to write to the tracker.
        } else if (this.tracker.writePlan)
          await landPlan(
            { tracker: this.tracker, forge: this.forge },
            applied,
            this.baseBranch,
            this.stopping.signal,
          );
        else await this.tracker.applyPlan?.(applied);
      } catch (error) {
        console.error(`[planning] not applied: ${(error as Error).message}`);
        return undefined;
      }
      this.state.approvedPlan = { key, plan, inputs };
      this.store.save();
      return plan;
    }
    if (seen === "unasked") {
      const label = "adult";
      if (this.tracker.createFinding)
        await this.tracker.createFinding(finding, "planning", label);
      else if (this.tracker.writeFinding)
        await landFinding(
          { tracker: this.tracker, forge: this.forge, config: this.config },
          finding,
          "planning",
          label,
          this.baseBranch,
          this.stopping.signal,
        );
    }
    return undefined;
  }
  // Before selection: report malformed issues, apply the role's safe format repairs through the tracker, and ask an adult issue for any intent that is missing, blocking the malformed issue on it.
  private async checkFormat(
    plan: Plan | undefined,
    reportOnly = false,
  ): Promise<void> {
    const queued = await this.candidates();
    const drafts = (await this.tracker.drafts?.()) ?? [];
    const issues = [...queued, ...drafts];
    const found = malformed(issues, this.config);
    const isQueued = (n: number) => queued.some((i) => i.number === n);
    for (const m of found)
      if (isQueued(m.issue)) this.heldForFormat.add(m.issue);
    const reportedDrafts = new Map<number, string>();
    for (const m of found) {
      const problems = m.problems.join("; ");
      if (!isQueued(m.issue)) reportedDrafts.set(m.issue, problems);
      if (
        isQueued(m.issue) ||
        this.reportedDraftFormat.get(m.issue) !== problems
      )
        console.error(`[format] issue #${m.issue} is malformed: ${problems}`);
    }
    this.reportedDraftFormat = reportedDrafts;
    if (reportOnly) return;
    const tracker = this.tracker;
    for (const m of found) {
      // Drafts are reported without making them eligible for selection.
      if (!isQueued(m.issue)) continue;
      const issue = issues.find((i) => i.number === m.issue)!;
      const repair =
        tracker.repairIssue || tracker.writeRepair
          ? plan?.repairs
              ?.filter((r) => r.issue === m.issue)
              .map((r) => safeRepair(issue, r, this.config))
              .find(Boolean)
          : undefined;
      if (repair) {
        const { issue: n, ...fields } = repair;
        await this.writeRepair(n, fields);
        if (!tracker.writeRepair) this.heldForFormat.delete(n);
        continue;
      }
      // A missing label alone is only reported: it says nothing about what is wanted.
      const wanted = intentProblems(m, this.config);
      if (!wanted.length) continue;
      const known = (await tracker.knownIssues?.()) ?? [];
      let question = intentQuestion({ ...m, problems: wanted });
      let prior = known.find((k) => k.key === question.key);
      while (prior?.state === "closed") {
        question = intentQuestion({ ...m, problems: wanted }, prior.number);
        prior = known.find((k) => k.key === question.key);
      }
      const { finding } = question;
      let asked = prior?.number;
      if (!prior) {
        if (tracker.createFinding)
          asked = (await tracker.createFinding(finding, "planning", "adult"))
            .number;
        else if (tracker.writeFinding)
          asked = (
            await landFinding(
              { tracker, forge: this.forge, config: this.config },
              finding,
              "planning",
              "adult",
              this.baseBranch,
              this.stopping.signal,
            )
          )?.number;
      }
      if (asked !== undefined)
        await this.writeRepair(m.issue, { blockedBy: [asked] });
    }
  }
  // A repair goes through the tracker: committed on the base and delivered when the tracker reads from the base, else written directly.
  private async writeRepair(
    number: number,
    repair: { body?: string; addLabels?: string[]; blockedBy?: number[] },
  ): Promise<void> {
    const tracker = this.tracker;
    if (!tracker.writeRepair) {
      await tracker.repairIssue?.(number, repair);
      return;
    }
    const base = await this.forge.base(this.baseBranch);
    const written = await tracker.writeRepair(number, repair, base.ref);
    if (!written) return;
    try {
      const delivered = await this.forge.deliver({
        signal: this.stopping.signal,
        branch: written.branch,
        sha: written.sha,
        base: base.branch,
        issue: number,
        title: `Repair format of issue ${number}`,
        body: `## Summary\n\ntoddler's host repaired the format of issue ${number} before selection.\n`,
      });
      if (delivered.state !== "landed" && delivered.state !== "waiting")
        console.error(
          `[format] repair of issue #${number} was not delivered (${delivered.state})`,
        );
    } finally {
      await tracker.discardFinding?.(written.branch);
    }
  }
  // Planning runs before a batch of selection, and again only when the queue or settings changed since (new accepted findings, tracker edits); callers refresh only while nothing is running. It only reads; a failure or invalid plan leaves the queue as it is.
  async planFirst(): Promise<void> {
    if (!this.planner) {
      try {
        await this.checkFormat(undefined);
      } catch (error) {
        console.error(`[format] ${(error as Error).message}`);
      }
      return;
    }
    // Set once the view is recorded: a planner failure after that is not retried, but a failed read is.
    let viewed = false;
    try {
      const issues = await this.candidates();
      // A refresh with nothing left to select has nothing to plan.
      if (this.planned !== undefined && !issues.length) return;
      const open = new Set((await this.tracker.issues()).map((i) => i.number));
      const blockers: Record<number, number[]> = {};
      for (const issue of issues)
        blockers[issue.number] = (
          (await this.lineage(issue)).blockers ?? []
        ).filter((b) => open.has(b));
      // Estimates are evidence only; without them the plan still holds.
      const timing = await this.planTiming?.().catch(() => undefined);
      const input = planInput(
        issues,
        this.state.jobs,
        {
          loops: this.loops,
          stageTimeoutMinutes: this.config.stageTimeoutMinutes,
          parallelLabel: this.config.parallelLabel,
        },
        timing,
        blockers,
      );
      const fingerprint = inputsKey(input);
      const orphans = orphanedWork(open, this.state.jobs);
      const view = `${fingerprint}:${orphans.join(",")}`;
      if (view === this.planned) return;
      // Toddler's own progress (an issue finished or landing, a blocker closed) only shrinks the queue: keep the plan, filtered, without calling the planner.
      const basis = this.plannedBasis;
      if (
        this.planned !== undefined &&
        basis &&
        basis.orphans === orphans.join(",") &&
        basis.settings === JSON.stringify(input.settings) &&
        input.issues.every((i) => {
          const old = basis.issues.get(i.number);
          return (
            old &&
            old.title === i.title &&
            old.body === i.body &&
            JSON.stringify(old.labels) === JSON.stringify(i.labels) &&
            JSON.stringify(old.blockers.filter((b) => open.has(b))) ===
              JSON.stringify(i.blockers)
          );
        })
      ) {
        const left = new Set(input.issues.map((i) => i.number));
        if (this.plan)
          this.plan = {
            order: this.plan.order.filter((e) => left.has(e.issue)),
          };
        this.scheduler.planParallel = new Set(
          this.plan ? parallelWork(this.plan) : [],
        );
        return;
      }
      this.planned = view;
      this.plannedBasis = {
        issues: new Map(input.issues.map((i) => [i.number, i])),
        settings: JSON.stringify(input.settings),
        orphans: orphans.join(","),
      };
      viewed = true;
      if (orphans.length) {
        // Ambiguous: no plan, no tracker or state writes; the queue stays as it is.
        this.unresolved = orphans;
        console.error(
          `[planning] unfinished work no longer queued: ${orphans.map((n) => `#${n}`).join(", ")}; needs a person's judgment, not replanning. To resume planning, finish the work (status landed) or delete those jobs from .sandcastle/state.json`,
        );
        this.plan = undefined;
        this.scheduler.planParallel = new Set();
        await this.checkFormat(undefined, true);
        return;
      }
      this.unresolved = [];
      const saved = this.state.approvedPlan;
      let proposed: Plan | undefined;
      if (saved?.inputs === fingerprint) {
        proposed = saved.plan;
      } else {
        const limit = Math.min(
          this.config.stageTimeoutMinutes * 60_000,
          (this.deadline ?? Infinity) - this.clock.now(),
        );
        proposed = await planOnce(this.planner, input, limit);
      }
      try {
        await this.checkFormat(proposed);
      } catch (error) {
        console.error(`[format] ${(error as Error).message}`);
      }
      this.plan =
        saved?.inputs === fingerprint
          ? proposed
          : await this.approve(proposed, fingerprint);
      this.scheduler.planParallel = new Set(
        this.plan ? parallelWork(this.plan) : [],
      );
    } catch {
      if (!viewed) this.planned = undefined;
      this.plan = undefined;
      this.scheduler.planParallel = new Set();
    }
  }

  async run(baseBranch: string, swept = false): Promise<RunOutcome> {
    this.baseBranch = baseBranch;
    this.timing?.record("run-start", undefined, { base: baseBranch });
    let stop: StopReason = { kind: "interrupted" };
    let slept = 0;
    this.started = new Date().toISOString();
    this.retried.clear();
    this.retrying = this.config.forge !== "none";
    let failure: { error: unknown } | undefined;
    const inflight = new Set<Promise<void>>();
    const track = (promise: Promise<void>) => {
      const tracked = promise
        .catch((error) => {
          failure ??= { error };
        })
        .finally(() => inflight.delete(tracked));
      inflight.add(tracked);
    };
    try {
      await this.removeLeftovers();
      if (!swept) await this.sweep();
      await this.resume(baseBranch);
      await this.planFirst();
      // One event loop: fill free slots, then wait for a slot or landing to finish a job, or a wake timer.
      while (true) {
        try {
          await this.waitOnline();
          this.passStart = this.clock.now();
          // Manual-merge rechecks: a backed-off one waits for its retry beside the rest of the work.
          await this.landing.recheck(this.stopping.signal);
          await this.cleanLanded();
          const fillWaits = [...this.failing]
            .filter(([key]) => key.startsWith("fill "))
            .some(([, entry]) => this.passStart < entry.until);
          // A refresh happens only between batches: never while an issue is running (one only landing is not running), so work in flight is not reordered.
          if (
            !this.working.size &&
            !this.finding &&
            !this.interrupted &&
            !!this.planner &&
            !fillWaits &&
            !failure
          ) {
            // Read the current base first (a files tracker reads a fixed commit), so landed findings are seen before fill selects them. A failed read leaves the old view; fill reports it.
            if (this.tracker.readFrom)
              try {
                const base = await this.forge.base(baseBranch);
                this.tracker.readFrom(await this.git(["rev-parse", base.ref]));
              } catch {}
            await this.planFirst();
          }
          if (
            !this.interrupted &&
            !failure &&
            !fillWaits &&
            !this.pastDeadlineIn(
              !this.loops.includes("implement-review")
                ? FINDER_MINUTES
                : this.loops.includes("testing")
                  ? Math.min(this.config.stageTimeoutMinutes, FINDER_MINUTES)
                  : this.config.stageTimeoutMinutes,
            ) &&
            this.loops.length
          ) {
            try {
              if (this.loops.includes("implement-review"))
                await this.fill(baseBranch, track);
              else await this.fillFinder(baseBranch, track);
            } catch (error) {
              if (!(error instanceof FillReadFailed)) throw error;
              if (await this.offlineAfter(error.cause)) continue;
              // The backoff is only noted: running work and quota polls carry on, and fill asks again once it ends.
              if (!(await this.forgeFailed(error.key, error.cause))) continue;
            }
          }
          if (failure) throw failure.error;
          const busy =
            this.working.size + this.landingJobs.size + (this.finding ? 1 : 0);
          if (!busy) {
            if (this.interrupted) break;
            if (this.pastDeadline) {
              stop = {
                kind: this.heldByQuota ? "waiting-on-quota" : "deadline",
              };
              break;
            }
            // A skipped issue or poll is waiting out its backoff: the run is not done.
            const retry = this.retryAt();
            if (retry !== undefined) {
              // Wake at the earlier of the forge retry and a quota hold's end.
              const quotaAt = this.scheduler.sleepPlan(
                busy,
                this.heldByQuota,
              )?.at;
              // A server run ends rather than spend hosted minutes asleep, backoff or not.
              if (this.server && quotaAt !== undefined) {
                stop = { kind: "waiting-on-quota" };
                break;
              }
              const wake = Math.min(retry, quotaAt ?? retry);
              // Never sleep past the last moment a stage could start.
              if (wake > this.lastStart) {
                stop = {
                  kind: this.heldByQuota ? "waiting-on-quota" : "deadline",
                };
                break;
              }
              await this.clock.wait(
                Math.max(0, wake - this.clock.now()),
                this.stopping.signal,
              );
              continue;
            }
            const plan = this.scheduler.sleepPlan(busy, this.heldByQuota);
            if (!plan) {
              stop = {
                kind: this.scheduler.anyAvailable()
                  ? "no-available-issues"
                  : this.server
                    ? "waiting-on-quota"
                    : "no-provider-quota",
              };
              break;
            }
            // A server run ends rather than spend hosted minutes asleep.
            if (this.server) {
              console.log(
                `[run] ${plan.detail.replace(/^sleeping/, "not sleeping (server mode); would wake")}`,
              );
              stop = { kind: "waiting-on-quota" };
              break;
            }
            if (plan.at > this.lastStart) {
              stop = {
                kind: this.heldByQuota ? "waiting-on-quota" : "deadline",
              };
              break;
            }
            console.log(
              `[run] ${slept ? "still stopped, " : ""}${plan.detail}`,
            );
            const from = this.clock.now();
            const asleep = this.timing?.span("sleeping", undefined, {
              reason: plan.detail,
            });
            await this.clock.wait(
              Math.max(0, plan.at - from),
              this.stopping.signal,
            );
            asleep?.({
              result: this.stopping.signal.aborted ? "interrupted" : "woke",
            });
            slept += this.clock.now() - from;
            console.log("[run] woke");
            if (this.interrupted) {
              stop = { kind: "interrupted-while-sleeping" };
              break;
            }
            continue;
          }
          // Idle except for a role session: the run waits for role work, then checks the backlog again.
          const roleWaitFrom =
            this.finding && !this.working.size && !this.landingJobs.size
              ? this.clock.now()
              : undefined;
          // The one wait: a slot or landing finishing, or the quota poll falling due.
          const due = this.scheduler.nextPollAt();
          const cancel = new AbortController();
          const waits: Promise<unknown>[] = [...inflight];
          // Re-armed every pass for the time left, so a wait that ends early still polls.
          // After an interrupt only in-flight work is awaited; an aborted wait would return at once and spin.
          if (due !== undefined && !this.interrupted)
            waits.push(
              this.clock
                .wait(
                  Math.max(0, due - this.clock.now()),
                  AbortSignal.any([this.stopping.signal, cancel.signal]),
                )
                .then(() => "poll"),
            );
          // A backed-off issue or poll is retried on time, whatever else is running.
          const retry = this.retryAt();
          if (retry !== undefined && !this.interrupted)
            waits.push(
              this.clock
                .wait(
                  Math.max(0, retry - this.clock.now()),
                  AbortSignal.any([this.stopping.signal, cancel.signal]),
                )
                .then(() => "retry"),
            );
          const woke = await Promise.race(waits);
          cancel.abort();
          if (roleWaitFrom !== undefined)
            this.waitedMs += this.clock.now() - roleWaitFrom;
          if (woke === "poll") {
            if (this.interrupted) continue;
            if (this.clock.now() >= due!) await this.scheduler.poll();
          }
        } catch (error) {
          if (!(await this.diskFailure(error))) throw error;
          failure = undefined;
          if (!(await this.recoverDisk(error))) {
            while (inflight.size) await Promise.all(inflight);
            break;
          }
        }
      }
    } catch (error) {
      stop = { kind: "host-error", error: error as Error };
      // Only host faults (and ranking failures) end the run; let in-flight stages end first.
      this.interrupted = true;
      if (error instanceof RankingError || error instanceof ForgeAuthError)
        this.scheduler.stop();
      // A promise settling here can still add another; wait until none is left.
      while (inflight.size) await Promise.all(inflight);
    }
    this.offlineSpan?.({ result: "run ended" });
    this.offlineSpan = undefined;
    for (const end of this.quotaSpans.values()) end();
    this.quotaSpans.clear();
    this.timing?.record("run-end", undefined, {
      stop: stop.kind,
      sleptMs: slept,
    });
    const jobs = Object.values(this.state.jobs);
    return {
      stop,
      loops: [...this.loops],
      ...(this.leftovers && {
        leftovers: {
          removed: this.leftovers.removed.map((l) => l.path),
          needsDecision: this.leftovers.needsDecision.map((l) => l.path),
        },
      }),
      ...(this.resumed && { resumed: this.resumed }),
      sleptMs: slept,
      ...(this.waitedMs > 0 && {
        roleWait: {
          ms: this.waitedMs,
          wrote: Object.fromEntries(this.roleIssues),
        },
      }),
      ...(this.diskLow && { diskLow: true }),
      offlineMs:
        this.offlineMs +
        (this.offlineSince === undefined
          ? 0
          : this.clock.now() - this.offlineSince),
      rateLimitedMs: this.rateLimitedMs,
      landed: [...this.landedThisRun],
      quotaHeld: [...this.heldIssues],
      ...(this.slotWaits?.().length && {
        slotWaits: this.slotWaits().map((w) => ({ ...w })),
      }),
      loginStopped: this.scheduler.quotas.loginStops(),
      quotaBackoff: this.config.providers.filter(
        (provider) => this.scheduler.quotas.retryAt(provider) !== undefined,
      ),
      quotaUnverified: this.config.providers.filter((provider) =>
        this.scheduler.quotas
          .stops(provider)
          .some((stop) => stop.kind === "unverified"),
      ),
      waiting: jobs
        .filter(
          (job) =>
            job.status === "approved" &&
            !job.attention &&
            (job.pr || !this.forge.request),
        )
        .map((job) => ({
          number: job.number,
          ref: job.pr ?? job.branch,
          ...(job.holdReason && { reason: job.holdReason }),
        })),
      cutOff: jobs
        .filter((job) => job.status === "landing" && !job.attention)
        .map((job) => job.number),
      uncommitted: [...this.landing.uncommitted].map(([number, paths]) => ({
        number,
        paths,
      })),
      attention: jobs
        .filter((job) => job.attention)
        .map((job) => ({
          number: job.number,
          reason: job.attention!.reason,
          detail: job.attention!.detail,
          ...(job.attention!.log && { log: job.attention!.log }),
        })),
    };
  }
}
