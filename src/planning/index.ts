// Owns the planning stage's contract: the credential-free input, the validated plan, and one bounded call before selection. Leaves running the agent, approval and tracker writes to other code.
import { createHash } from "node:crypto";
import type { Issue } from "../issues/index.ts";
import type { Repair } from "./format.ts";
import type { PlanTiming } from "../plan-estimates.ts";

export interface PlanInput {
  issues: {
    number: number;
    title: string;
    body: string;
    labels: string[];
    // Open issues that must finish first; the planner must not schedule this issue before them.
    blockers: number[];
  }[];
  // Estimates from `toddler plan --json`, passed through as evidence.
  estimates?: PlanTiming;
  // Saved run state the planner needs to continue: job number to status.
  jobs: Record<number, string>;
  settings: {
    loops: readonly string[];
    stageTimeoutMinutes: number;
    // The label that already marks an issue as able to run beside others.
    parallelLabel?: string;
  };
}

export interface PlanEntry {
  issue: number;
  priority: number;
  dependencies: number[];
  parallelSafe: boolean;
  // Why it may run beside other issues: required when parallelSafe. Evidence of no conflict, not just different file names.
  parallelBasis?: string;
  reason: string;
  // An estimate, not a promise; say so in the text.
  estimate?: string;
  // What the estimate rests on (e.g. "similar"), when known.
  estimateBasis?: string;
}
export interface Plan {
  order: PlanEntry[];
  // Format corrections the role proposes; the host applies only the safe ones.
  repairs?: Repair[];
}

// Runs the planning agent on the input and returns its text; it is given nothing but the input.
export type Planner = (input: PlanInput) => Promise<string>;

// What a saved plan rests on: the queued issues and settings. Estimates and job progress change every run and do not invalidate a plan.
export function inputsKey(input: PlanInput): string {
  return createHash("sha1")
    .update(JSON.stringify({ issues: input.issues, settings: input.settings }))
    .digest("hex");
}

// Unfinished jobs whose issue left the tracker's open backlog (jobs merely held back, e.g. awaiting landing, keep an open issue): whether they were dropped on purpose is a person's call, so resuming stops short of planning.
export function orphanedWork(
  open: ReadonlySet<number>,
  jobs: Record<
    number,
    { status?: string; pr?: unknown; deliveredSha?: string }
  >,
): number[] {
  return Object.entries(jobs)
    .filter(
      ([n, j]) =>
        j.status !== "landed" &&
        !open.has(Number(n)) &&
        // Delivered work (a PR or SHA handed over) merged by a person between runs is settled by landing's recheck, not a judgment call.
        !(
          (j.status === "approved" || j.status === "landing") &&
          (j.pr || j.deliveredSha)
        ),
    )
    .map(([n]) => Number(n))
    .sort((a, b) => a - b);
}

// Only listed fields are copied, so tokens and other config never reach the planner.
export function planInput(
  issues: Issue[],
  jobs: Record<number, { status?: string }>,
  settings: PlanInput["settings"],
  estimates?: PlanTiming,
  blockers: Record<number, number[]> = {},
): PlanInput {
  return {
    issues: issues.map((i) => ({
      number: i.number,
      title: i.title,
      body: i.body ?? "",
      labels: [...i.labels],
      blockers: [...(blockers[i.number] ?? [])],
    })),
    ...(estimates === undefined ? {} : { estimates }),
    jobs: Object.fromEntries(
      Object.entries(jobs).map(([n, j]) => [n, j.status ?? ""]),
    ),
    settings: {
      loops: [...settings.loops],
      stageTimeoutMinutes: settings.stageTimeoutMinutes,
      ...(settings.parallelLabel === undefined
        ? {}
        : { parallelLabel: settings.parallelLabel }),
    },
  };
}

const record = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const count = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v > 0;

// A basis must cite conflict evidence (shared state, a contract, tests...), and must not rest on files or paths differing.
const cites =
  /\b(shared|conflicts?|contracts?|interfaces?|schemas?|state|tests?|fixtures?|config(uration)?|database|migrations?|lockfile|api)\b/i;
const namesFiles =
  /\b(files?|paths?|directories|folders?)\b|\.(ts|js|tsx|md|json|py)\b|\b(src|lib)\//i;
const pathToken = /\S*\/\S*|\S+\.(ts|js|tsx|md|json|py)\b/gi;
const noConflict = /\b(no|not|neither|nor|without|never)\s+conflicts?\b/gi;
// Evidence words count only outside file/path talk and bare "no conflicts" claims: "different files, so no conflicts" fails.
const onlyPaths = (basis: string) =>
  !cites.test(
    (namesFiles.test(basis) ? basis.replace(/\btests?\b/gi, " ") : basis)
      .replace(pathToken, " ")
      .replace(noConflict, " ")
      .replace(namesFiles, " "),
  );

// The issues the plan marks able to run beside others: what the scheduler is handed.
export function parallelWork(plan: Plan): number[] {
  return plan.order
    .filter((e) => e.parallelSafe && e.dependencies.length === 0)
    .map((e) => e.issue);
}

// The whole plan or nothing: any bad entry rejects it. Entries must name queued issues, each once, with dependencies on queued issues.
export function checkPlan(
  text: string,
  queued: number[],
  blockers: Record<number, number[]> = {},
): Plan | undefined {
  try {
    const value: unknown = JSON.parse(text);
    if (!record(value) || !Array.isArray(value.order)) return undefined;
    const seen = new Set<number>();
    const order: PlanEntry[] = [];
    for (const e of value.order) {
      if (
        !record(e) ||
        !count(e.issue) ||
        !queued.includes(e.issue) ||
        seen.has(e.issue) ||
        !count(e.priority) ||
        !Array.isArray(e.dependencies) ||
        !e.dependencies.every(
          (d) => count(d) && queued.includes(d) && d !== e.issue,
        ) ||
        typeof e.parallelSafe !== "boolean" ||
        (e.parallelBasis !== undefined &&
          typeof e.parallelBasis !== "string") ||
        (e.parallelSafe === true &&
          (typeof e.parallelBasis !== "string" ||
            e.parallelBasis.trim() === "" ||
            onlyPaths(e.parallelBasis) ||
            e.dependencies.length > 0)) ||
        typeof e.reason !== "string" ||
        e.reason.trim() === "" ||
        (e.estimate !== undefined && typeof e.estimate !== "string") ||
        (e.estimateBasis !== undefined &&
          typeof e.estimateBasis !== "string") ||
        false
      )
        return undefined;
      seen.add(e.issue);
      order.push({
        issue: e.issue,
        priority: e.priority,
        dependencies: [...(e.dependencies as number[])],
        parallelSafe: e.parallelSafe,
        ...(e.parallelBasis === undefined
          ? {}
          : { parallelBasis: e.parallelBasis }),
        reason: e.reason,
        ...(e.estimate === undefined ? {} : { estimate: e.estimate }),
        ...(e.estimateBasis === undefined
          ? {}
          : { estimateBasis: e.estimateBasis }),
      });
    }
    const rank = new Map(order.map((e) => [e.issue, e.priority]));
    for (const e of order)
      for (const b of blockers[e.issue] ?? []) {
        if (!queued.includes(b)) continue;
        const r = rank.get(b);
        if (r === undefined || r >= e.priority) return undefined;
        // A declared blocker is never weakened: a dependent is not parallel-safe beside its prerequisite.
        if (e.parallelSafe) return undefined;
      }
    // Malformed repairs are dropped one by one; they never reject the plan.
    const repairs = Array.isArray(value.repairs)
      ? value.repairs.flatMap((r): Repair[] =>
          record(r) &&
          count(r.issue) &&
          queued.includes(r.issue) &&
          (r.body === undefined || typeof r.body === "string") &&
          (r.addLabels === undefined ||
            (Array.isArray(r.addLabels) &&
              r.addLabels.every((l) => typeof l === "string")))
            ? [
                {
                  issue: r.issue,
                  ...(r.body === undefined ? {} : { body: r.body as string }),
                  ...(r.addLabels === undefined
                    ? {}
                    : { addLabels: [...(r.addLabels as string[])] }),
                },
              ]
            : [],
        )
      : [];
    return { order, ...(repairs.length ? { repairs } : {}) };
  } catch {
    return undefined;
  }
}

// The built-in planner: queue order by issue number, each issue independent. It runs no agent and reads nothing but its input.
// Estimates are not needed: with none it still plans, and blockers alone decide what may go first.
export const defaultPlanner: Planner = async (input) => {
  const queued = new Set(input.issues.map((i) => i.number));
  const left = [...input.issues].sort((a, b) => a.number - b.number);
  const done = new Set<number>();
  const order: PlanEntry[] = [];
  const estimates = new Map(
    (input.estimates?.estimates ?? []).map((e) => [e.issue, e]),
  );
  while (left.length) {
    const at = left.findIndex((i) =>
      i.blockers.every((b) => !queued.has(b) || done.has(b)),
    );
    // A blocker cycle has no valid order; planOnce turns this into no plan and the queue stays as it is.
    if (at < 0) throw new Error("blocker cycle");
    const [issue] = left.splice(at, 1);
    done.add(issue.number);
    const est = estimates.get(issue.number);
    // No blockers is not evidence of safety: only an issue already labelled parallel-safe is marked.
    const label = input.settings.parallelLabel;
    const safe =
      label !== undefined &&
      issue.labels.includes(label) &&
      issue.blockers.every((b) => !queued.has(b));
    order.push({
      issue: issue.number,
      priority: order.length + 1,
      dependencies: issue.blockers.filter((b) => queued.has(b)),
      parallelSafe: safe,
      ...(safe
        ? {
            parallelBasis: `Carries the ${label} label, set by a person who judged it independent; no open blockers. No shared state or conflicts were found by the built-in planner itself.`,
          }
        : {}),
      ...(est
        ? {
            estimate: `~${est.p50Minutes} min (estimate, 85th percentile ~${est.p85Minutes} min)`,
            estimateBasis: est.basis,
          }
        : {}),
      reason: "Queue order: lowest issue number first, after its blockers.",
    });
  }
  return JSON.stringify({ order });
};

// One planning call, given at most `timeoutMs`. A failed or late call or invalid output yields no plan, so the queue is left as it is.
export async function planOnce(
  planner: Planner,
  input: PlanInput,
  timeoutMs = Infinity,
): Promise<Plan | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const late = new Promise<never>((_, reject) => {
      if (Number.isFinite(timeoutMs))
        timer = setTimeout(
          () => reject(new Error("planning timed out")),
          Math.max(0, timeoutMs),
        );
    });
    const text = await Promise.race([planner(input), late]);
    return checkPlan(
      text,
      input.issues.map((i) => i.number),
      Object.fromEntries(input.issues.map((i) => [i.number, i.blockers])),
    );
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}
export * from "./approval.ts";
export * from "./format.ts";
export * from "./agent.ts";
