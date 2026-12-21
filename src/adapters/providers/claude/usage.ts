// Owns Claude usage and stream limit parsing; leaves fetching and login to sibling files.
import { validateUsage } from "../../../infrastructure/utils/index.ts";
import type { Reading, Window } from "../../../infrastructure/utils/index.ts";
import type { StreamLimit } from "../shared.ts";
interface ClaudeLimit {
  kind: string;
  percent?: number | null;
  utilization?: number | null;
  resets_at?: string | null;
  scope?: { model?: { display_name?: string }; surface?: unknown } | null;
}
export interface ClaudeUsage {
  limits?: ClaudeLimit[] | null;
}
export function claudeUsage(result: ClaudeUsage, now = Date.now()): Reading {
  if (!Array.isArray(result.limits))
    throw new Error("Claude did not return limits");
  let fiveHour: Window | null = null,
    weekly: Window | null = null;
  const weeklyByModel: Record<string, Window> = {};
  for (const row of result.limits) {
    if (row.scope?.surface) continue;
    if (
      row.kind !== "session" &&
      row.kind !== "weekly_all" &&
      !(row.kind === "weekly_scoped" && row.scope?.model?.display_name)
    )
      continue;
    const percent = row.percent ?? row.utilization;
    if (percent == null) continue;
    if (!Number.isFinite(percent))
      throw new Error("Invalid Claude usage percentage");
    const window = {
      remainingPercent: 100 - percent,
      resetsAt: row.resets_at == null ? null : Date.parse(row.resets_at) / 1000,
    };
    if (row.kind === "session") fiveHour = window;
    else if (row.kind === "weekly_all") weekly = window;
    else if (row.kind === "weekly_scoped" && row.scope?.model?.display_name)
      weeklyByModel[row.scope.model.display_name] = window;
  }
  if (!weekly) throw new Error("Claude did not return weekly usage");
  return validateUsage(
    { observedAt: now, allowed: null, fiveHour, weekly, weeklyByModel },
    now,
  );
}
export function claudeStreamLimit(line: string): StreamLimit | undefined {
  let event: any;
  try {
    event = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (event?.type !== "rate_limit_event") return undefined;
  const info = event.rate_limit_info;
  if (
    typeof info?.rateLimitType !== "string" ||
    typeof info.utilization !== "number" ||
    !Number.isFinite(info.utilization)
  )
    return undefined;
  return {
    type: info.rateLimitType,
    utilization: Math.min(100, Math.max(0, info.utilization * 100)),
    resetsAt: Number.isFinite(info.resetsAt) ? info.resetsAt : null,
  };
}
// The windows the usage endpoint gives, from the latest stream event of each limit type.
export function claudeStreamReading(
  limits: StreamLimit[],
  now = Date.now(),
): Reading {
  let fiveHour: Window | null = null,
    weekly: Window | null = null;
  const weeklyByModel: Record<string, Window> = {};
  for (const limit of limits) {
    const window = {
      remainingPercent: 100 - limit.utilization,
      resetsAt: limit.resetsAt,
    };
    const bucket = /^seven_day_(?!overage)(\w+)$/.exec(limit.type)?.[1];
    if (limit.type === "five_hour") fiveHour = window;
    else if (limit.type === "seven_day") weekly = window;
    else if (bucket)
      weeklyByModel[bucket[0].toUpperCase() + bucket.slice(1)] = window;
  }
  return validateUsage(
    { observedAt: now, allowed: null, fiveHour, weekly, weeklyByModel },
    now,
  );
}
