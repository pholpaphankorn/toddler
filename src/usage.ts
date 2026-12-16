// Owns the usage reading shape and its validation; loads nothing, so provider adapters and quota can both use it.
export interface Window {
  remainingPercent: number;
  resetsAt: number | null;
}
export interface Reading {
  observedAt: number;
  fiveHour: Window | null;
  weekly: Window | null;
  weeklyByModel: Record<string, Window>;
  // The provider's own yes/no on ordinary usage; null when it gives none.
  allowed: boolean | null;
}
// maxAgeMs is the source's 60s contract; a re-check of a throttled reading adds the cache's age.
export function validateUsage(
  value: Reading,
  now = Date.now(),
  maxAgeMs = 60_000,
): Reading {
  if (
    !value ||
    typeof value !== "object" ||
    !Number.isFinite(value.observedAt) ||
    value.observedAt > now + 5_000 ||
    now - value.observedAt > maxAgeMs ||
    !("fiveHour" in value) ||
    !("weekly" in value) ||
    !value.weeklyByModel ||
    typeof value.weeklyByModel !== "object" ||
    Array.isArray(value.weeklyByModel)
  )
    throw new Error(
      "Invalid quota reading; see README for the override JSON contract",
    );
  const window = (entry: Window | null): Window | null => {
    if (entry === null) return null;
    if (
      !entry ||
      !Number.isFinite(entry.remainingPercent) ||
      entry.remainingPercent < 0 ||
      entry.remainingPercent > 100 ||
      (entry.resetsAt !== null && !Number.isFinite(entry.resetsAt))
    )
      throw new Error(
        "Invalid quota window; see README for the override JSON contract",
      );
    return entry.resetsAt !== null && entry.resetsAt <= now / 1000
      ? { ...entry, remainingPercent: 100 }
      : entry;
  };
  return {
    observedAt: value.observedAt,
    allowed: typeof value.allowed === "boolean" ? value.allowed : null,
    fiveHour: window(value.fiveHour),
    weekly: window(value.weekly),
    weeklyByModel: Object.fromEntries(
      Object.entries(value.weeklyByModel).map(([key, entry]) => {
        const checked = window(entry);
        if (!checked) throw new Error("Invalid per-model quota window");
        return [key, checked];
      }),
    ),
  };
}
