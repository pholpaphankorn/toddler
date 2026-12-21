// Owns the run's Markdown summary and writing it to a file. Leaves deciding the outcome to outcome.ts.
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { redact } from "../../infrastructure/utils/index.ts";
import { endReason, type RunOutcome } from "./outcome.ts";

// One line of an issue's reason: the first line only, never a transcript.
const brief = (text: string) => {
  const first = redact(text.trim().split("\n")[0] ?? "");
  return first.length > 200 ? `${first.slice(0, 200)}…` : first;
};

const cutOffCause = (kind: string) =>
  kind === "deadline"
    ? "the --for deadline"
    : kind === "waiting-on-quota"
      ? "quota ran out"
      : "the run ended";

// A Markdown account of the run: what landed, what needs attention and why, what it waits for. It holds no token and no agent output beyond a failure's first line.
export function renderSummary(outcome: RunOutcome): string {
  const list = (items: string[]) =>
    items.length ? items.map((item) => `- ${item}`) : ["- none"];
  const held = outcome.quotaHeld ?? [];
  return [
    "# toddler run",
    "",
    `Ended: ${endReason(outcome.stop)}`,
    "",
    "## Landed",
    ...list(outcome.landed.map((n) => `#${n}: landed`)),
    "",
    "## Needs attention",
    ...list(
      outcome.attention.map(
        (job) => `#${job.number}: ${job.reason}: ${brief(job.detail)}`,
      ),
    ),
    "",
    "## Waiting",
    ...list([
      ...outcome.waiting.map(
        (job) =>
          `#${job.number}: waiting on you (${job.ref})${job.reason ? `: ${brief(job.reason)}` : ""}`,
      ),
      ...(outcome.cutOff ?? []).map(
        (n) => `#${n}: landing cut off (${cutOffCause(outcome.stop.kind)})`,
      ),
      ...held.map((n) => `#${n}: waiting on quota`),
      ...(outcome.slotWaits ?? []).map(
        (w) =>
          `machine slot: ${w.what} ${w.ms === undefined ? "is still waiting" : `waited ${Math.round(w.ms / 1000)}s`} for ${w.reason ?? "a free session slot"}`,
      ),
      ...(outcome.stop.kind === "waiting-on-quota" && !held.length
        ? ["quota: no provider has quota; run again after it resets"]
        : []),
      ...(outcome.stop.kind === "deadline"
        ? ["time: the --for deadline left no room for another stage"]
        : []),
    ]),
    "",
  ].join("\n");
}

// `$GITHUB_STEP_SUMMARY` when set, else a file under the run logs; the file is appended to, as GitHub expects.
export function writeSummary(
  outcome: RunOutcome,
  root: string,
  stamp: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const path =
    env.GITHUB_STEP_SUMMARY ||
    join(root, ".sandcastle/logs", `summary-${stamp}.md`);
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, renderSummary(outcome));
  return path;
}
