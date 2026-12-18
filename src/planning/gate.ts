// Owns the planning gate before selection: the format check and its safe repairs, the plan and its approval, and the one read-only planning agent call. Leaves the run loop and the candidate list to the Runner, the agent's session to the stage, and the writes themselves to the tracker and landing.
import type { Config } from "../config/index.ts";
import type { State } from "../jobs.ts";
import type { Issue } from "../issues/index.ts";
import type { Forge } from "../forge/index.ts";
import type { Plan } from "../plan-record.ts";
import type { PlanTiming } from "../plan-estimates.ts";
import type { StageRunner } from "../stage/index.ts";
import type { Scheduler } from "../scheduler.ts";
import type { Tracker } from "../tracker/index.ts";
import { providerAdapters } from "../providers/index.ts";
import type { ProviderAdapter } from "../providers/index.ts";
import { landFinding, landPlan } from "../landing/index.ts";
import {
  intentProblems,
  intentQuestion,
  malformed,
  safeRepair,
} from "./format.ts";
import {
  planChanges,
  proposal,
  substantiveChanges,
  verdict,
  type QueueEntry,
} from "./approval.ts";
import {
  inputsKey,
  orphanedWork,
  parallelWork,
  planInput,
  planOnce,
  type Planner,
} from "./index.ts";

// What the gate reads from the Runner. Each member is read when used, so a collaborator replaced on the Runner is the one the gate calls.
export interface PlanningDeps {
  readonly config: Config;
  readonly state: State;
  save(): void;
  readonly tracker: Tracker;
  readonly forge: Forge;
  readonly scheduler: Pick<Scheduler, "planParallel" | "modelFor" | "reserve">;
  stages(): StageRunner;
  stopSignal(): AbortSignal;
  baseBranch(): string;
  // The open issues the run may select now, without the ones the format check holds back.
  candidates(): Promise<Issue[]>;
  lineage(issue: Issue): Promise<{ blockers?: number[] }>;
  git(args: string[]): Promise<string>;
  readonly planner?: Planner;
  readonly planTiming?: () => Promise<PlanTiming>;
  readonly loops: readonly string[];
  deadline(): number | undefined;
  now(): number;
}

// The first configured provider whose adapter states it can run read-only; undefined when none does.
export function readOnlyProvider<P extends string>(
  configured: readonly P[],
  adapters: Record<string, ProviderAdapter>,
): P | undefined {
  return configured.find((name) => adapters[name]?.readOnly);
}

export class PlanningGate {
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
  // Issues the format check held back from selection, and the problems last reported for each draft.
  private heldForFormat = new Set<number>();
  private reportedDraftFormat = new Map<number, string>();

  private readonly deps: PlanningDeps;

  constructor(deps: PlanningDeps) {
    this.deps = deps;
  }

  // Whether this run has a planner; without one, the gate only checks formats.
  get enabled(): boolean {
    return this.deps.planner !== undefined;
  }

  // Drops the issues the format check holds back from selection.
  withoutHeld(found: Issue[]): Issue[] {
    return this.heldForFormat.size
      ? found.filter((i) => !this.heldForFormat.has(i.number))
      : found;
  }

  // One read-only agent call for the planning role on the landed base. Undefined when no provider can run it now: a provider must state it can run read-only, be configured, and have quota left.
  async agent(
    prompt: string,
    signal: AbortSignal,
  ): Promise<string | undefined> {
    const provider = readOnlyProvider(
      this.deps.config.providers,
      providerAdapters,
    );
    if (provider === undefined) return undefined;
    const model = this.deps.scheduler.modelFor("planning", provider);
    const stages = this.deps.stages();
    if (model === undefined || !stages.score) return undefined;
    const base = await this.deps.forge.base(this.deps.baseBranch());
    const sha = await this.deps.git(["rev-parse", base.ref]);
    const reservation = this.deps.scheduler.reserve(provider, model);
    try {
      return await stages.score(
        sha,
        provider,
        model,
        prompt,
        AbortSignal.any([signal, reservation.signal, this.deps.stopSignal()]),
      );
    } finally {
      reservation.release();
    }
  }

  // A plan that changes priorities or dependencies is used only once a person accepts it; until then, or on rejection, the queue stays as it is.
  private async approve(
    plan: Plan | undefined,
    inputs?: string,
  ): Promise<Plan | undefined> {
    if (!plan) return undefined;
    const issues = (await this.deps.candidates()).sort(
      (a, b) => a.number - b.number,
    );
    const queued = new Set(issues.map((i) => i.number));
    const current: QueueEntry[] = [];
    // Blockers outside the queue (closed ones) are not the plan's to change; they travel with every change set.
    const outside = new Map<number, number[]>();
    for (const [index, issue] of issues.entries()) {
      const blockers =
        (await this.deps.tracker.lineage?.(issue))?.blockers ?? [];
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
          this.deps.config.parallelLabel !== undefined &&
          issue.labels.includes(this.deps.config.parallelLabel),
      });
    }
    const approved = this.deps.state.approvedPlan;
    // Priority is not read back from the tracker, so a plan already approved and applied still differs from the queue; keep using it.
    if (approved && JSON.stringify(approved.plan) === JSON.stringify(plan)) {
      if (approved.inputs !== inputs) {
        approved.inputs = inputs;
        this.deps.save();
      }
      return approved.plan;
    }
    const changes = substantiveChanges(current, plan);
    if (!changes.length) return plan;
    const { finding, key } = proposal(changes);
    if (approved?.key === key) {
      if (approved.inputs !== inputs) {
        approved.inputs = inputs;
        this.deps.save();
      }
      return approved.plan;
    }
    const seen = verdict((await this.deps.tracker.knownIssues?.()) ?? [], key);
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
        } else if (this.deps.tracker.writePlan)
          await landPlan(
            { tracker: this.deps.tracker, forge: this.deps.forge },
            applied,
            this.deps.baseBranch(),
            this.deps.stopSignal(),
          );
        else await this.deps.tracker.applyPlan?.(applied);
      } catch (error) {
        console.error(`[planning] not applied: ${(error as Error).message}`);
        return undefined;
      }
      this.deps.state.approvedPlan = { key, plan, inputs };
      this.deps.save();
      return plan;
    }
    if (seen === "unasked") {
      const label = "adult";
      if (this.deps.tracker.createFinding)
        await this.deps.tracker.createFinding(finding, "planning", label);
      else if (this.deps.tracker.writeFinding)
        await landFinding(
          {
            tracker: this.deps.tracker,
            forge: this.deps.forge,
            config: this.deps.config,
          },
          finding,
          "planning",
          label,
          this.deps.baseBranch(),
          this.deps.stopSignal(),
        );
    }
    return undefined;
  }

  // Before selection: report malformed issues, apply the role's safe format repairs through the tracker, and ask an adult issue for any intent that is missing, blocking the malformed issue on it.
  async checkFormat(plan: Plan | undefined, reportOnly = false): Promise<void> {
    const queued = await this.deps.candidates();
    const drafts = (await this.deps.tracker.drafts?.()) ?? [];
    const issues = [...queued, ...drafts];
    const found = malformed(issues, this.deps.config);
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
    const tracker = this.deps.tracker;
    for (const m of found) {
      // Drafts are reported without making them eligible for selection.
      if (!isQueued(m.issue)) continue;
      const issue = issues.find((i) => i.number === m.issue)!;
      const repair =
        tracker.repairIssue || tracker.writeRepair
          ? plan?.repairs
              ?.filter((r) => r.issue === m.issue)
              .map((r) => safeRepair(issue, r, this.deps.config))
              .find(Boolean)
          : undefined;
      if (repair) {
        const { issue: n, ...fields } = repair;
        await this.writeRepair(n, fields);
        if (!tracker.writeRepair) this.heldForFormat.delete(n);
        continue;
      }
      // A missing label alone is only reported: it says nothing about what is wanted.
      const wanted = intentProblems(m, this.deps.config);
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
              { tracker, forge: this.deps.forge, config: this.deps.config },
              finding,
              "planning",
              "adult",
              this.deps.baseBranch(),
              this.deps.stopSignal(),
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
    const tracker = this.deps.tracker;
    if (!tracker.writeRepair) {
      await tracker.repairIssue?.(number, repair);
      return;
    }
    const base = await this.deps.forge.base(this.deps.baseBranch());
    const written = await tracker.writeRepair(number, repair, base.ref);
    if (!written) return;
    try {
      const delivered = await this.deps.forge.deliver({
        signal: this.deps.stopSignal(),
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
    const planner = this.deps.planner;
    if (!planner) {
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
      const issues = await this.deps.candidates();
      // A refresh with nothing left to select has nothing to plan.
      if (this.planned !== undefined && !issues.length) return;
      const open = new Set(
        (await this.deps.tracker.issues()).map((i) => i.number),
      );
      const blockers: Record<number, number[]> = {};
      for (const issue of issues)
        blockers[issue.number] = (
          (await this.deps.lineage(issue)).blockers ?? []
        ).filter((b) => open.has(b));
      // Estimates are evidence only; without them the plan still holds.
      const timing = await this.deps.planTiming?.().catch(() => undefined);
      const input = planInput(
        issues,
        this.deps.state.jobs,
        {
          loops: this.deps.loops,
          stageTimeoutMinutes: this.deps.config.stageTimeoutMinutes,
          parallelLabel: this.deps.config.parallelLabel,
        },
        timing,
        blockers,
      );
      const fingerprint = inputsKey(input);
      const orphans = orphanedWork(open, this.deps.state.jobs);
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
        this.deps.scheduler.planParallel = new Set(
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
        this.deps.scheduler.planParallel = new Set();
        await this.checkFormat(undefined, true);
        return;
      }
      this.unresolved = [];
      const saved = this.deps.state.approvedPlan;
      let proposed: Plan | undefined;
      if (saved?.inputs === fingerprint) {
        proposed = saved.plan;
      } else {
        const limit = Math.min(
          this.deps.config.stageTimeoutMinutes * 60_000,
          (this.deps.deadline() ?? Infinity) - this.deps.now(),
        );
        proposed = await planOnce(planner, input, limit);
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
      this.deps.scheduler.planParallel = new Set(
        this.plan ? parallelWork(this.plan) : [],
      );
    } catch {
      if (!viewed) this.planned = undefined;
      this.plan = undefined;
      this.deps.scheduler.planParallel = new Set();
    }
  }
}
