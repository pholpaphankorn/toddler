// Owns the old Runner class, which nothing uses now that callers and tests build with createRun(): it forwards each member to the run it builds and holds nothing itself but the few members a test may replace. Leaves everything a run does to index.ts and the files it connects.
import { resolveParentControl } from "../../domain/config/index.ts";
import type { Issue } from "../../domain/issues/index.ts";
import type { Job } from "../../domain/jobs/index.ts";
import type { Prompt } from "../../infrastructure/utils/index.ts";
import type { Reservation } from "../scheduler/index.ts";
import type { ReadRules } from "./base.ts";
import type { BudgetOutage } from "./budget.ts";
import { createRun, type Run, type RunnerOptions } from "./index.ts";
import type { Track } from "./loop.ts";
import { rolePrompt } from "./prompts.ts";
import type { StageCalls } from "./stage-call.ts";
import { interrupted } from "./stop.ts";

export class Runner implements BudgetOutage {
  private readonly parts: Run;
  constructor(options: RunnerOptions) {
    this.parts = createRun({
      ...options,
      readRules: (ref) => this.readRules(ref),
      rolePrompt: (role) => this.rolePrompt(role),
    });
  }
  // Tests replace these two after the Runner is built.
  readRules: ReadRules = (ref) => resolveParentControl(this.root, { ref });
  rolePrompt(role: "implementation" | "review"): Promise<Prompt> {
    return rolePrompt({ root: this.root, config: this.config }, role);
  }

  // The run and the session around it.
  run(baseBranch: string, swept?: boolean) {
    return this.parts.run(baseBranch, swept);
  }
  defaultBranch(plan?: boolean) {
    return this.parts.defaultBranch(plan);
  }
  sweep(issues?: Issue[]) {
    return this.parts.sweep(issues);
  }
  waitUntilReady() {
    return this.parts.waitUntilReady();
  }
  waitForLockDisk() {
    return this.parts.waitForLockDisk();
  }
  recoverDisk(error: unknown) {
    return this.parts.recoverDisk(error);
  }
  retryDisk<T>(action: () => Promise<T>) {
    return this.parts.retryDisk(action);
  }
  get notifyAttention(): (() => void) | undefined {
    return this.parts.hooks.attention;
  }
  set notifyAttention(notify: (() => void) | undefined) {
    this.parts.hooks.attention = notify;
  }
  get interrupted(): boolean {
    return interrupted(this.parts.stop);
  }
  set interrupted(value: true) {
    if (value) this.stopping.abort();
  }
  get stopping() {
    return this.parts.stop.stopping;
  }
  cancelDelivery() {
    this.parts.stop.forced.abort();
  }
  get deadline(): number | undefined {
    return this.parts.stop.deadline;
  }
  set deadline(at: number | undefined) {
    this.parts.stop.deadline = at;
  }

  // Single steps.
  fill(baseBranch: string, track: Track) {
    return this.parts.fill(baseBranch, track);
  }
  work(
    issue: Issue,
    baseBranch: string,
    baseRef?: string,
    first?: Reservation,
  ) {
    return this.parts.work(issue, baseBranch, baseRef, first);
  }
  land(issue: Issue) {
    return this.parts.land(issue);
  }
  attend(issue: Issue, job: Job, action: () => Promise<void>) {
    return this.parts.attend(issue, job, action);
  }
  stage(...args: Parameters<StageCalls["run"]>) {
    return this.parts.stage(...args);
  }
  candidates(preview?: boolean) {
    return this.parts.candidates(preview);
  }
  lineage(issue: Issue) {
    return this.parts.lineage(issue);
  }
  resume(baseBranch: string) {
    return this.parts.resume(baseBranch);
  }
  budgeted() {
    return this.parts.budgeted();
  }

  // The parts.
  get root() {
    return this.parts.root;
  }
  get config() {
    return this.parts.config;
  }
  get loops() {
    return this.parts.loops;
  }
  get state() {
    return this.parts.store.state;
  }
  get pids() {
    return this.parts.pids;
  }
  get clock() {
    return this.parts.scheduler.clock;
  }
  get scheduler() {
    return this.parts.scheduler;
  }
  get tracker() {
    return this.parts.tracker;
  }
  get forge() {
    return this.parts.forge;
  }
  get stages() {
    return this.parts.stages;
  }
  get timing() {
    return this.parts.timing;
  }
  get account() {
    return this.parts.account;
  }
  get planning() {
    return this.parts.planning;
  }
  get finders() {
    return this.parts.finders;
  }
  get landing() {
    return this.parts.landing;
  }
  get working() {
    return this.parts.slots.working;
  }
  get landingJobs() {
    return this.parts.slots.landing;
  }
  get retried() {
    return this.parts.loop.retried;
  }
  get started() {
    return this.parts.loop.started;
  }
  get startedAt() {
    return this.parts.startedAt;
  }
  get diskLow() {
    return this.parts.disk.low;
  }
  get leftovers() {
    return this.parts.cleanup.leftovers;
  }

  // The outage handling.
  get retrying(): boolean {
    return this.parts.outage.retrying;
  }
  set retrying(value: boolean) {
    this.parts.outage.retrying = value;
  }
  get limited() {
    return this.parts.outage.limited;
  }
  get offlineSince() {
    return this.parts.outage.offlineSince;
  }
  get rateLimitedMs() {
    return this.parts.outage.rateLimitedMs;
  }
  forgeFailed(key: string, error: unknown) {
    return this.parts.outage.forgeFailed(key, error);
  }
  gate() {
    return this.parts.outage.gate();
  }
  pay(...args: Parameters<BudgetOutage["pay"]>) {
    return this.parts.outage.pay(...args);
  }
  holdAccount() {
    return this.parts.outage.holdAccount();
  }
  rateLimitSleep(message: string) {
    return this.parts.outage.rateLimitSleep(message);
  }
}
