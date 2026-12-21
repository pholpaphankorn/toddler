// Reads Codex rate limits into a quota Reading; leaves fetching them to rpc.ts.
import { validateUsage } from "../../../infrastructure/utils/index.ts";
import type { Reading, Window } from "../../../infrastructure/utils/index.ts";
interface CodexWindow {
  usedPercent: number;
  resetsAt: number | null;
  windowDurationMins?: number;
}
interface CodexBucket {
  limitId?: string;
  normalModelSlug?: string | null;
  primary?: CodexWindow | null;
  secondary?: CodexWindow | null;
}
export interface CodexRateLimits {
  ordinaryUsageAllowed?: boolean | null;
  rateLimits?: CodexBucket;
  rateLimitsByLimitId?: Record<string, CodexBucket>;
}
export function codexUsage(result: CodexRateLimits, now = Date.now()): Reading {
  const bucket =
    result.rateLimitsByLimitId?.codex ??
    (result.rateLimits?.limitId === "codex" ? result.rateLimits : undefined);
  if (!bucket) throw new Error("Codex quota bucket 'codex' was not returned");
  const find = (b: CodexBucket, duration: number): Window | null => {
    const entry = [b.primary, b.secondary].find(
      (w) =>
        w &&
        typeof w.windowDurationMins === "number" &&
        Math.abs(w.windowDurationMins - duration) <= duration * 0.05,
    );
    if (entry && !Number.isFinite(entry.usedPercent))
      throw new Error("Invalid Codex usage percentage");
    return entry
      ? { remainingPercent: 100 - entry.usedPercent, resetsAt: entry.resetsAt }
      : null;
  };
  const weeklyByModel: Record<string, Window> = {};
  for (const [id, b] of Object.entries(result.rateLimitsByLimitId ?? {})) {
    const weekly = find(b, 10080);
    if (id !== "codex" && b.normalModelSlug && weekly)
      weeklyByModel[b.normalModelSlug] = weekly;
  }
  return validateUsage(
    {
      observedAt: now,
      allowed:
        typeof result.ordinaryUsageAllowed === "boolean"
          ? result.ordinaryUsageAllowed
          : null,
      fiveHour: find(bucket, 300),
      weekly: find(bucket, 10080),
      weeklyByModel,
    },
    now,
  );
}
