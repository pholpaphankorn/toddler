// Owns the planning stage's contract: the credential-free input, the validated plan, and one bounded call before selection. Leaves running the agent, approval and tracker writes to other code.
import type { Issue } from "../issues/index.ts";
import type { Repair } from "./format.ts";

export interface PlanInput {
  issues: { number: number; title: string; body: string; labels: string[] }[];
  // Estimates from `toddler plan --json`, passed through as evidence.
  estimates?: unknown;
  // Saved run state the planner needs to continue: job number to status.
  jobs: Record<number, string>;
  settings: { loops: readonly string[]; stageTimeoutMinutes: number };
}

export interface PlanEntry {
  issue: number;
  priority: number;
  dependencies: number[];
  parallelSafe: boolean;
  reason: string;
  estimate?: string;
}
export interface Plan {
  order: PlanEntry[];
  // Format corrections the role proposes; the host applies only the safe ones.
  repairs?: Repair[];
}

// Runs the planning agent on the input and returns its text; it is given nothing but the input.
export type Planner = (input: PlanInput) => Promise<string>;

// Only listed fields are copied, so tokens and other config never reach the planner.
export function planInput(
  issues: Issue[],
  jobs: Record<number, { status?: string }>,
  settings: PlanInput["settings"],
  estimates?: unknown,
): PlanInput {
  return {
    issues: issues.map((i) => ({
      number: i.number,
      title: i.title,
      body: i.body ?? "",
      labels: [...i.labels],
    })),
    ...(estimates === undefined ? {} : { estimates }),
    jobs: Object.fromEntries(
      Object.entries(jobs).map(([n, j]) => [n, j.status ?? ""]),
    ),
    settings: {
      loops: [...settings.loops],
      stageTimeoutMinutes: settings.stageTimeoutMinutes,
    },
  };
}

const record = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const count = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v > 0;

// The whole plan or nothing: any bad entry rejects it. Entries must name queued issues, each once, with dependencies on queued issues.
export function checkPlan(text: string, queued: number[]): Plan | undefined {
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
        typeof e.reason !== "string" ||
        e.reason.trim() === "" ||
        (e.estimate !== undefined && typeof e.estimate !== "string")
      )
        return undefined;
      seen.add(e.issue);
      order.push({
        issue: e.issue,
        priority: e.priority,
        dependencies: [...(e.dependencies as number[])],
        parallelSafe: e.parallelSafe,
        reason: e.reason,
        ...(e.estimate === undefined ? {} : { estimate: e.estimate }),
      });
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
export const defaultPlanner: Planner = async (input) =>
  JSON.stringify({
    order: [...input.issues]
      .sort((a, b) => a.number - b.number)
      .map((issue, index) => ({
        issue: issue.number,
        priority: index + 1,
        dependencies: [],
        parallelSafe: true,
        reason: "Queue order: lowest issue number first.",
      })),
  });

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
    );
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}
export * from "./approval.ts";
export * from "./format.ts";
