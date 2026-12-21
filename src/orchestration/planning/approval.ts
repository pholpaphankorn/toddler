// Owns the approval gate for a proposed plan: which changes are substantive, the one adult issue that asks, and the verdict read back. Leaves filing the issue and selection to the caller.
import { createHash } from "node:crypto";
import { findingKey, type KnownIssue } from "../../domain/findings/index.ts";
import type { NewIssue, PlanChange } from "../../adapters/tracker/index.ts";
import type { Plan } from "../../domain/jobs/index.ts";

// An issue's priority and dependencies as the queue holds them now.
export interface QueueEntry {
  issue: number;
  priority: number;
  dependencies: number[];
  // Already labelled parallel-safe by a person.
  parallelSafe?: boolean;
}

const same = (a: number[], b: number[]) =>
  [...a].sort().join() === [...b].sort().join();
const list = (n: number[]) =>
  n.length ? n.map((d) => `#${d}`).join(", ") : "none";

// Priority, dependency and newly granted parallel-safety changes count, since each changes what runs; reasons and estimates do not.
export function substantiveChanges(
  current: QueueEntry[],
  plan: Plan,
): string[] {
  const now = new Map(current.map((e) => [e.issue, e]));
  const changes: string[] = [];
  const known = plan.order.filter((e) => now.has(e.issue));
  // Priorities count by order, so renumbering that keeps the order is not a change.
  const rank = (priority: (n: number) => number) => {
    const sorted = known
      .map((e) => e.issue)
      .sort((a, b) => priority(a) - priority(b) || a - b);
    return (issue: number) => sorted.indexOf(issue) + 1;
  };
  const before = rank((n) => now.get(n)!.priority);
  const after = rank((n) => known.find((e) => e.issue === n)!.priority);
  for (const e of known) {
    const old = now.get(e.issue)!;
    if (before(e.issue) !== after(e.issue))
      changes.push(
        `#${e.issue}: priority ${before(e.issue)} -> ${after(e.issue)}`,
      );
    if (!same(old.dependencies, e.dependencies))
      changes.push(
        `#${e.issue}: depends on ${list(old.dependencies)} -> ${list(e.dependencies)}`,
      );
    if (e.parallelSafe && !old.parallelSafe)
      changes.push(
        `#${e.issue}: run in parallel with other work (basis: ${e.parallelBasis ?? "none given"})`,
      );
  }
  return changes;
}

// The same substantive changes as data for a tracker: only what changes, so unrelated fields never travel with it.
export function planChanges(current: QueueEntry[], plan: Plan): PlanChange[] {
  const now = new Map(current.map((e) => [e.issue, e]));
  const known = plan.order.filter((e) => now.has(e.issue));
  const rank = (priority: (n: number) => number) => {
    const sorted = known
      .map((e) => e.issue)
      .sort((a, b) => priority(a) - priority(b) || a - b);
    return (issue: number) => sorted.indexOf(issue) + 1;
  };
  const before = rank((n) => now.get(n)!.priority);
  const after = rank((n) => known.find((e) => e.issue === n)!.priority);
  // A cycle may run through an issue the plan leaves alone, so check the whole queue as it would be after the change.
  const graph = new Map(current.map((e) => [e.issue, e.dependencies]));
  for (const e of known) graph.set(e.issue, e.dependencies);
  const state = new Map<number, 1 | 2>();
  const visit = (n: number) => {
    if (state.get(n) === 2) return;
    if (state.get(n) === 1)
      throw new Error(`plan makes #${n} depend on itself`);
    state.set(n, 1);
    for (const d of graph.get(n) ?? []) visit(d);
    state.set(n, 2);
  };
  for (const n of graph.keys()) visit(n);
  const changes: PlanChange[] = [];
  // Stored numbers may come from earlier plans, so once the order changes every issue whose stored number is not its new rank is rewritten.
  const reorder = known.some((e) => before(e.issue) !== after(e.issue));
  for (const e of known) {
    const old = now.get(e.issue)!;
    const change: PlanChange = { issue: e.issue };
    if (reorder && old.priority !== after(e.issue))
      change.priority = after(e.issue);
    if (!same(old.dependencies, e.dependencies))
      change.dependencies = [...e.dependencies];
    if (change.priority !== undefined || change.dependencies)
      changes.push(change);
  }
  return changes;
}

const bullets = (items: string[]) =>
  items.length ? items.map((i) => `- ${i}`).join("\n") : "- none";

// One adult issue for the whole plan. Its key follows the changes, so a different plan is asked about again.
export function proposal(
  changes: string[],
  repairs: string[] = [],
): { finding: NewIssue; key: string } {
  const fingerprint = {
    role: "planning",
    rule: "queue-plan",
    file: "queue",
    symbol: createHash("sha1")
      .update(changes.join("\n"))
      .digest("hex")
      .slice(0, 12),
  };
  return {
    key: findingKey(fingerprint),
    finding: {
      title: "Approve proposed queue changes",
      steps: [],
      expected: "A person accepts or rejects these changes.",
      actual: `Substantive changes (priority, dependencies or parallel-safety; they change which issue toddler picks next):\n${bullets(changes)}\n\nFormat-only repairs (no effect on selection):\n${bullets(repairs)}`,
      acceptance: [
        "Accept: close this issue as completed.",
        "Reject: close this issue as won't fix. With no response the queue stays as it is.",
      ],
      fingerprint,
    },
  };
}

export type Verdict = "accepted" | "rejected" | "pending" | "unasked";

export function verdict(known: KnownIssue[], key: string): Verdict {
  const asked = known.filter((k) => k.key === key);
  if (asked.some((k) => k.state === "closed" && !k.wontfix)) return "accepted";
  if (asked.some((k) => k.state === "closed")) return "rejected";
  return asked.length ? "pending" : "unasked";
}
