// What a run hands back: why it stopped and where every job stands. summarize turns it into the end-of-run lines.
export type StopReason =
  | { kind: "no-available-issues" }
  | { kind: "no-provider-quota" }
  | { kind: "interrupted" }
  | { kind: "interrupted-while-sleeping" }
  | { kind: "host-error"; error: Error }
  // Toddler itself threw where nothing catches it: a bug, never a normal way to end.
  | { kind: "crashed"; error: Error };

// The short form of an attention's detail: its first line, and where the full output is.
export function attentionSummary(detail: string, log?: string): string {
  const first = detail.trim().split("\n")[0] ?? "";
  return `${first}${log ? ` (full output: ${log})` : ""}`;
}

export interface RunOutcome {
  stop: StopReason;
  // Milliseconds spent sleeping across the run.
  sleptMs: number;
  // Milliseconds the forge was unreachable across the run.
  offlineMs: number;
  // Providers whose quota could not be read when the run ended.
  quotaUnverified: string[];
  // Providers held by a shared usage back-off, which no stage start waits through.
  quotaBackoff?: string[];
  // Providers still stopped for a lost login, with the command that signs in again.
  loginStopped?: { provider: string; command: string }[];
  // Milliseconds slept on forge rate limits across the run.
  rateLimitedMs: number;
  // Issue numbers in landing order.
  landed: number[];
  // Jobs waiting on phol: the request URL, or the branch when the forge opens none.
  waiting: { number: number; ref: string }[];
  // Jobs landing is holding back because phol has uncommitted edits to the same paths in the checked-out base.
  uncommitted?: { number: number; paths: string[] }[];
  // What a run on a fresh checkout rebuilt from the forge: adopted requests, deleted branches, issues started again.
  resumed?: { adopted: number[]; deleted: string[]; restarted: number[] };
  attention: { number: number; reason: string; detail: string; log?: string }[];
  // Leftovers older than a week: paths removed, and preserved worktrees with uncommitted edits kept for a person to decide.
  leftovers?: { removed: string[]; needsDecision: string[] };
}

// The short reason a run's log ends with.
export const endReason = (stop: StopReason) =>
  stop.kind === "crashed"
    ? "crashed: toddler bug"
    : stop.kind === "host-error"
      ? stop.error.message
      : stop.kind.replaceAll("-", " ");

const stopLine = (stop: StopReason) =>
  stop.kind === "crashed"
    ? "Stopped: crashed: toddler bug."
    : stop.kind === "no-available-issues"
      ? "Stopped: no available issues."
      : stop.kind === "no-provider-quota"
        ? "Stopped: no provider has verified quota above its stop thresholds."
        : stop.kind === "interrupted"
          ? "Stopped: run interrupted."
          : stop.kind === "interrupted-while-sleeping"
            ? "Stopped: run interrupted while sleeping."
            : `Stopped: ${stop.error.message}`;

export function summarize(outcome: RunOutcome): {
  lines: string[];
  exitCode: 0 | 1;
} {
  const list = (items: string[]) => items.join(", ") || "none";
  return {
    lines: [
      stopLine(outcome.stop),
      ...(outcome.sleptMs
        ? [`Slept: ${Math.round(outcome.sleptMs / 60_000)} min in total`]
        : []),
      ...(outcome.offlineMs
        ? [`Offline: ${Math.round(outcome.offlineMs / 60_000)} min in total`]
        : []),
      ...(outcome.quotaUnverified.length
        ? [`Quota unverified: ${outcome.quotaUnverified.join(", ")}`]
        : []),
      ...(outcome.quotaBackoff?.length
        ? [`Waiting for quota back-off: ${outcome.quotaBackoff.join(", ")}`]
        : []),
      ...(outcome.loginStopped?.length
        ? [
            `Login stopped: ${outcome.loginStopped!.map((s) => `${s.provider} (${s.command.startsWith("set ") ? "" : "run "}${s.command})`).join(", ")}`,
          ]
        : []),
      ...(outcome.rateLimitedMs
        ? [
            `Rate-limit sleeps: ${Math.round(outcome.rateLimitedMs / 60_000)} min in total`,
          ]
        : []),
      ...(outcome.leftovers?.removed.length
        ? [`Removed leftovers: ${list(outcome.leftovers.removed)}`]
        : []),
      ...(outcome.leftovers?.needsDecision.length
        ? [
            `Leftovers with uncommitted edits, yours to decide: ${list(outcome.leftovers.needsDecision)}`,
          ]
        : []),
      ...(outcome.resumed
        ? [
            `Resumed from the forge: adopted ${list(outcome.resumed.adopted.map((n) => `#${n}`))}; deleted ${list(outcome.resumed.deleted)}; restarted ${list(outcome.resumed.restarted.map((n) => `#${n}`))}`,
          ]
        : []),
      `Landed this run: ${list(outcome.landed.map((n) => `#${n}`))}`,
      `Waiting on you: ${list(outcome.waiting.map((job) => `#${job.number} ${job.ref}`))}`,
      ...(outcome.uncommitted?.length
        ? [
            `Waiting on uncommitted base edits: ${list(outcome.uncommitted.map((job) => `#${job.number}${job.paths.length ? ` (${job.paths.join(", ")})` : ""}`))}`,
          ]
        : []),
      `Needs attention: ${list(outcome.attention.map((job) => `#${job.number} ${job.reason}: ${attentionSummary(job.detail, job.log)}`))}`,
    ],
    exitCode:
      outcome.attention.length || outcome.stop.kind === "crashed" ? 1 : 0,
  };
}
