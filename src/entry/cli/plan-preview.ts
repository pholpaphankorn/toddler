// Owns the preview of a fill as text or JSON. Leaves deciding the fill itself to scheduler/fill-pass.ts.
import { providerAdapters } from "../../adapters/providers/index.ts";
import type { Provider, Role } from "../../domain/config/index.ts";
import {
  fillPass,
  type Fill,
  type Wait,
} from "../../orchestration/scheduler/index.ts";
import type { Issue } from "../../domain/issues/index.ts";
import type { Job } from "../../domain/jobs/index.ts";
import { type Reading, type Window } from "../../domain/quota/index.ts";
import { adultLines, type AdultEstimate } from "../../domain/timing/index.ts";
import {
  timingLines,
  type PlanTiming,
} from "../../orchestration/estimates/index.ts";
import {
  localWhen,
  type Scheduler,
} from "../../orchestration/scheduler/index.ts";

// What the first fill would start; every reservation is released before returning.
export function previewFill(
  scheduler: Scheduler,
  issues: Issue[],
  jobs: Record<number, Job | undefined>,
): Fill {
  const fill = fillPass(scheduler, issues, jobs, []);
  for (const { reservation } of fill.starts) reservation.release();
  return fill;
}

export function planJson(
  scheduler: Scheduler,
  fill: Fill,
  adults: AdultEstimate[] = [],
  timing?: PlanTiming,
) {
  const { quotas } = scheduler;
  return {
    ...(timing ? { estimates: timing.estimates, tonight: timing.tonight } : {}),
    ...(adults.length ? { adults } : {}),
    quotas: Object.fromEntries(
      quotas.providers("reading").map((p) => [p, quotas.reading(p)]),
    ),
    unavailable: Object.fromEntries(
      quotas.providers("sleeping").flatMap((p) => {
        const wide = quotas.sleeps(p).find((s) => s.model === undefined);
        return wide ? [[p, wide.reason]] : [];
      }),
    ),
    unavailableModels: Object.fromEntries(
      quotas.providers("modelSleeping").map((p) => [
        p,
        Object.fromEntries(
          quotas
            .sleeps(p)
            .filter((s) => s.model !== undefined)
            .map((s) => [s.model, s.reason]),
        ),
      ]),
    ),
    next: fill.starts.map(({ issue, stage, reservation }) => ({
      issue: issue.number,
      title: issue.title,
      stage,
      provider: reservation.provider,
      model: reservation.model,
    })),
  };
}

export function planText(
  scheduler: Scheduler,
  fill: Fill,
  adults: AdultEstimate[] = [],
  timing?: PlanTiming,
  calibrationLine?: string,
): string {
  const { config, quotas } = scheduler;
  const now = scheduler.clock.now();
  const when = (ms: number) => localWhen(ms, now);
  const resets = (w?: Window | null) =>
    w?.resetsAt ? ` (resets ${when(w.resetsAt * 1000)})` : "";
  const left = (name: string, w?: Window | null) =>
    w ? `${name} ${w.remainingPercent}% left${resets(w)}` : `${name} n/a`;
  // How a sleep ends, from its reason; the model (if any) picks the window a threshold is read from.
  const wakeWhen = (
    provider: Provider,
    reason: string,
    reading?: Reading,
    model?: string,
  ) => {
    const threshold = /^(fiveHour|weekly) remaining .*\(sleep at (\d+)%\)/.exec(
      reason,
    );
    if (threshold) {
      const windows =
        threshold[1] === "fiveHour"
          ? [reading?.fiveHour]
          : [
              reading?.weekly,
              ...Object.entries(reading?.weeklyByModel ?? {})
                .filter(
                  ([label]) =>
                    model !== undefined &&
                    providerAdapters[provider].modelMatches(label, model),
                )
                .map(([, w]) => w),
            ];
      const window = windows
        .filter((w): w is Window => !!w)
        .sort((a, b) => a.remainingPercent - b.remainingPercent)[0];
      return `wakes when a reading is above ${threshold[2]}%${resets(window)}`;
    }
    const held = /held until (\S+)$/.exec(reason);
    if (held) return `held until ${held[1]}`;
    if (
      quotas
        .sleeps(provider)
        .some((s) => s.model === undefined && s.kind === "unverified")
    )
      return "recheck on next read";
    return "wakes when a reading allows it; recheck on next read";
  };
  const why = ({ reason, role }: Wait) =>
    reason.kind === "no-slot"
      ? "not started: no free slot"
      : reason.kind === "not-parallel-safe"
        ? `waits: not parallel-safe, ${reason.blockers.map((i) => `#${i.number}`).join(", ")} running`
        : config.providers
            .map(
              (p) =>
                `${p} sleeping for ${scheduler.modelsOf(role, p).join(", ")}`,
            )
            .join(", ");
  const out = ["Providers"];
  for (const provider of config.providers) {
    const reading = quotas.reading(provider);
    out.push(
      `  ${provider}: ` +
        (reading
          ? `${left("5h", reading.fiveHour)}, ${left("weekly", reading.weekly)}`
          : "usage unknown") +
        `, running ${scheduler.running(provider)}`,
    );
    const providerSleeps = quotas.sleeps(provider);
    const wide = providerSleeps.find((s) => s.model === undefined)?.reason;
    if (wide)
      out.push(
        `    ${provider} sleeping: ${wide}; ${wakeWhen(provider, wide, reading)}`,
      );
    for (const { model, reason } of providerSleeps.filter(
      (s) => s.model !== undefined,
    ))
      out.push(
        `    ${provider} (${model}) sleeping: ${reason}; ${wakeWhen(provider, reason, reading, model)}`,
      );
  }
  out.push("", "Models (in preference order)");
  for (const role of Object.keys(config.roles) as Role[])
    for (const provider of config.providers) {
      const inUse = scheduler.modelFor(role, provider);
      out.push(
        `  ${role} ${provider}: ` +
          scheduler
            .modelsOf(role, provider)
            .map((m) => (m === inUse ? `${m} (in use)` : m))
            .join(", "),
      );
    }
  const holders = fill.starts.map((s) => `#${s.issue.number}`);
  const lines = [...fill.starts, ...fill.waits].sort((a, b) => a.at - b.at);
  // Like the run loop: it sleeps only with nothing started or landing and a stage held by quota.
  const wake = scheduler.sleepPlan(
    fill.starts.length + fill.landing.length,
    fill.heldByQuota,
  );
  out.push(
    "",
    "Slots",
    `  ${config.maxParallelIssues - holders.length} of ${config.maxParallelIssues} free` +
      (holders.length ? ` (held by ${holders.join(", ")})` : ""),
    "",
    `Next stages (ranking: ${config.ranking})`,
  );
  if (!lines.length) out.push("  none");
  for (const line of lines) {
    const { issue, stage } = line;
    out.push(
      `  #${issue.number} ${issue.title}: ${stage} ` +
        ("reservation" in line
          ? `→ ${line.reservation.provider} (${line.reservation.model})`
          : `— ${why(line)}`),
    );
  }
  if (adults.length)
    out.push("", "Adult issues (person time)", ...adultLines(adults));
  if (timing) out.push("", ...timingLines(timing));
  out.push(
    "",
    wake
      ? `Would ${wake.detail.replace(/^sleeping/, "sleep")}`
      : "Would sleep: no",
  );
  if (calibrationLine) out.push("", calibrationLine);
  return out.join("\n");
}
