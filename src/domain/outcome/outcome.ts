// What a run hands back: why it stopped and where every job stands. runOutcome builds it from what the run loop knows at the end; summarize turns it into the end-of-run lines.
import type { Provider } from "../config/index.ts";
import type { Job } from "../jobs/index.ts";
import type { Quotas } from "../quota/index.ts";

export type StopReason =
  | { kind: "no-available-issues" }
  | { kind: "no-provider-quota" }
  | { kind: "interrupted" }
  // The `--for` deadline left no room for another stage.
  | { kind: "deadline" }
  // Server mode: quota is sleeping, and the run ends instead of sleeping.
  | { kind: "waiting-on-quota" }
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
  // The loops the run started.
  loops?: string[];
  // Milliseconds spent sleeping across the run.
  sleptMs: number;
  // Set only for a run that sat idle waiting for role loops: the time, and the issues each role wrote.
  roleWait?: { ms: number; wrote: Record<string, number> };
  // Milliseconds the forge was unreachable across the run.
  offlineMs: number;
  // Providers whose quota could not be read when the run ended.
  quotaUnverified: string[];
  // The run ended while new stages were held for low disk.
  diskLow?: boolean;
  // Providers held by a shared usage back-off, which no stage start waits through.
  quotaBackoff?: string[];
  // Providers still sleeping for a lost login, with the command that signs in again.
  loginSleeping?: { provider: string; command: string }[];
  // Milliseconds slept on forge rate limits across the run.
  rateLimitedMs: number;
  // Issue numbers in landing order.
  landed: number[];
  // Jobs waiting on phol: the request URL, or the branch when the forge opens none.
  waiting: { number: number; ref: string; reason?: string }[];
  // Jobs still landing when the --for deadline ended their wait.
  cutOff?: number[];
  // Jobs landing is holding back because phol has uncommitted edits to the same paths in the checked-out base.
  uncommitted?: { number: number; paths: string[] }[];
  // What a run on a fresh checkout rebuilt from the forge: adopted requests, deleted branches, issues started again.
  resumed?: { adopted: number[]; deleted: string[]; restarted: number[] };
  attention: { number: number; reason: string; detail: string; log?: string }[];
  // Each wait for a machine session slot; `ms` is absent for one still waiting.
  slotWaits?: { what: string; ms?: number; reason?: string }[];
  // Issues held back for quota when the run ended.
  quotaHeld?: number[];
  // Leftovers older than a week: paths removed, and preserved worktrees with uncommitted edits kept for a person to decide.
  leftovers?: { removed: string[]; needsDecision: string[] };
}

// What the run loop knows when a run ends.
export interface RunEnd {
  stop: StopReason;
  loops: readonly string[];
  sleptMs: number;
  // Time the run sat idle waiting for role loops, and the issues each role wrote.
  roleWaitMs: number;
  roleIssues: ReadonlyMap<string, number>;
  // Time offline, an outage still open included.
  offlineMs: number;
  rateLimitedMs: number;
  diskLow: boolean;
  landed: Iterable<number>;
  quotaHeld: readonly number[];
  slotWaits: readonly { what: string; ms?: number; reason?: string }[];
  providers: readonly Provider[];
  quotas: Pick<Quotas, "loginSleeps" | "retryAt" | "sleeps">;
  leftovers?: {
    removed: { path: string }[];
    needsDecision: { path: string }[];
  };
  resumed?: RunOutcome["resumed"];
  jobs: readonly Job[];
  // The forge opens a request per job; without one an approved job waits on its branch.
  opensRequests: boolean;
  uncommitted: ReadonlyMap<number, string[]>;
}

export function runOutcome(end: RunEnd): RunOutcome {
  return {
    stop: end.stop,
    loops: [...end.loops],
    ...(end.leftovers && {
      leftovers: {
        removed: end.leftovers.removed.map((l) => l.path),
        needsDecision: end.leftovers.needsDecision.map((l) => l.path),
      },
    }),
    ...(end.resumed && { resumed: end.resumed }),
    sleptMs: end.sleptMs,
    ...(end.roleWaitMs > 0 && {
      roleWait: {
        ms: end.roleWaitMs,
        wrote: Object.fromEntries(end.roleIssues),
      },
    }),
    ...(end.diskLow && { diskLow: true }),
    offlineMs: end.offlineMs,
    rateLimitedMs: end.rateLimitedMs,
    landed: [...end.landed],
    quotaHeld: [...end.quotaHeld],
    ...(end.slotWaits.length && {
      slotWaits: end.slotWaits.map((w) => ({ ...w })),
    }),
    loginSleeping: end.quotas.loginSleeps(),
    quotaBackoff: end.providers.filter(
      (provider) => end.quotas.retryAt(provider) !== undefined,
    ),
    quotaUnverified: end.providers.filter((provider) =>
      end.quotas.sleeps(provider).some((sleep) => sleep.kind === "unverified"),
    ),
    waiting: end.jobs
      .filter(
        (job) =>
          job.status === "approved" &&
          !job.attention &&
          (job.pr || !end.opensRequests),
      )
      .map((job) => ({
        number: job.number,
        ref: job.pr ?? job.branch,
        ...(job.holdReason && { reason: job.holdReason }),
      })),
    cutOff: end.jobs
      .filter((job) => job.status === "landing" && !job.attention)
      .map((job) => job.number),
    uncommitted: [...end.uncommitted].map(([number, paths]) => ({
      number,
      paths,
    })),
    attention: end.jobs
      .filter((job) => job.attention)
      .map((job) => ({
        number: job.number,
        reason: job.attention!.reason,
        detail: job.attention!.detail,
        ...(job.attention!.log && { log: job.attention!.log }),
      })),
  };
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
        ? "Stopped: no provider has verified quota above its sleep thresholds."
        : stop.kind === "deadline"
          ? "Stopped: the --for deadline left no room for another stage."
          : stop.kind === "waiting-on-quota"
            ? "Stopped: waiting on quota (server mode does not sleep)."
            : stop.kind === "interrupted"
              ? "Stopped: run interrupted."
              : stop.kind === "interrupted-while-sleeping"
                ? "Stopped: run interrupted while sleeping."
                : `Stopped: ${stop.error.message}`;

// What the process exits with: 0 nothing needs attention, 1 something does, 2 the run waits on quota.
export const EXIT_ATTENTION = 1;
export const EXIT_WAITING_ON_QUOTA = 2;

export function summarize(outcome: RunOutcome): {
  lines: string[];
  exitCode: 0 | 1 | 2;
} {
  const list = (items: string[]) => items.join(", ") || "none";
  return {
    lines: [
      stopLine(outcome.stop),
      ...(outcome.sleptMs
        ? [`Slept: ${Math.round(outcome.sleptMs / 60_000)} min in total`]
        : []),
      ...(outcome.roleWait
        ? [
            `Waited for roles: ${Math.round(outcome.roleWait.ms / 60_000)} min; issues written: ${
              Object.entries(outcome.roleWait.wrote)
                .map(([role, n]) => `${role} ${n}`)
                .join(", ") || "none"
            }`,
          ]
        : []),
      ...(outcome.offlineMs
        ? [`Offline: ${Math.round(outcome.offlineMs / 60_000)} min in total`]
        : []),
      ...(outcome.diskLow
        ? ["Disk low: no new stage starts until space returns"]
        : []),
      ...(outcome.quotaUnverified.length
        ? [`Quota unverified: ${outcome.quotaUnverified.join(", ")}`]
        : []),
      ...(outcome.quotaBackoff?.length
        ? [`Waiting for quota back-off: ${outcome.quotaBackoff.join(", ")}`]
        : []),
      ...(outcome.loginSleeping?.length
        ? [
            `Sleeping for login: ${outcome.loginSleeping!.map((s) => `${s.provider} (${s.command.startsWith("set ") ? "" : "run "}${s.command})`).join(", ")}`,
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
      `Waiting on you: ${list(outcome.waiting.map((job) => `#${job.number} ${job.ref}${job.reason ? ` (${job.reason})` : ""}`))}`,
      ...(outcome.uncommitted?.length
        ? [
            `Waiting on uncommitted base edits: ${list(outcome.uncommitted.map((job) => `#${job.number}${job.paths.length ? ` (${job.paths.join(", ")})` : ""}`))}`,
          ]
        : []),
      `Needs attention: ${list(outcome.attention.map((job) => `#${job.number} ${job.reason}: ${attentionSummary(job.detail, job.log)}`))}`,
    ],
    exitCode:
      outcome.attention.length || outcome.stop.kind === "crashed"
        ? EXIT_ATTENTION
        : outcome.stop.kind === "waiting-on-quota"
          ? EXIT_WAITING_ON_QUOTA
          : 0,
  };
}
