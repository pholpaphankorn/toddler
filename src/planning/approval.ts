// Owns the approval gate for a proposed plan: which changes are substantive, the one adult issue that asks, and the verdict read back. Leaves filing the issue and selection to the caller.
import { createHash } from "node:crypto";
import { findingKey, type KnownIssue } from "../findings/dedupe.ts";
import type { Finding } from "../tracker/index.ts";
import type { Plan } from "./index.ts";

// An issue's priority and dependencies as the queue holds them now.
export interface QueueEntry {
  issue: number;
  priority: number;
  dependencies: number[];
}

const same = (a: number[], b: number[]) =>
  [...a].sort().join() === [...b].sort().join();
const list = (n: number[]) =>
  n.length ? n.map((d) => `#${d}`).join(", ") : "none";

// Only priority and dependency changes count; parallel-safety, reasons and estimates do not affect selection.
export function substantiveChanges(
  current: QueueEntry[],
  plan: Plan,
): string[] {
  const now = new Map(current.map((e) => [e.issue, e]));
  const changes: string[] = [];
  for (const e of plan.order) {
    const old = now.get(e.issue);
    if (!old) continue;
    if (old.priority !== e.priority)
      changes.push(`#${e.issue}: priority ${old.priority} -> ${e.priority}`);
    if (!same(old.dependencies, e.dependencies))
      changes.push(
        `#${e.issue}: depends on ${list(old.dependencies)} -> ${list(e.dependencies)}`,
      );
  }
  return changes;
}

const bullets = (items: string[]) =>
  items.length ? items.map((i) => `- ${i}`).join("\n") : "- none";

// One adult issue for the whole plan. Its key follows the changes, so a different plan is asked about again.
export function proposal(
  changes: string[],
  repairs: string[] = [],
): { finding: Finding; key: string } {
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
      actual: `Substantive changes (priority or dependencies; they change which issue toddler picks next):\n${bullets(changes)}\n\nFormat-only repairs (no effect on selection):\n${bullets(repairs)}`,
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
