// Owns sleep conditions, thresholds, the allowed check and reading validation; leaves reading providers to reading.ts and run-time sleep state to index.ts.
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Defaults, Provider } from "../config/index.ts";
import { weeklyLeft, type Reading } from "./reading.ts";
import { validateUsage } from "../../infrastructure/utils/index.ts";

export { validateUsage };

export type SleepCondition = (input: {
  provider: Provider;
  reading: Reading;
  models: string[];
}) => { reason: string; model?: string }[];
export class SleepConditionError extends Error {}

export async function loadSleepConditions(
  root: string,
  config: Defaults,
): Promise<SleepCondition[]> {
  return Promise.all(
    config.sleepConditions.map(async (name) => {
      let condition: SleepCondition;
      try {
        const module = await import(pathToFileURL(resolve(root, name)).href);
        if (typeof module.default !== "function")
          throw new Error("default export must be a function");
        condition = module.default;
      } catch (error) {
        throw new SleepConditionError(
          `Sleep condition module ${name}: ${String((error as Error)?.message ?? error)}`,
        );
      }
      return (input) => {
        try {
          const result = condition(input);
          if (result instanceof Promise) void result.catch(() => {});
          if (
            !Array.isArray(result) ||
            Array.from(result).some(
              (sleep) =>
                !sleep ||
                typeof sleep.reason !== "string" ||
                !sleep.reason.trim() ||
                (sleep.model !== undefined &&
                  !input.models.includes(sleep.model)),
            )
          )
            throw new Error(
              "must return an array of sleeps with nonempty reasons and valid models synchronously",
            );
          return result;
        } catch (error) {
          throw new SleepConditionError(
            `Sleep condition module ${name}: ${String((error as Error)?.message ?? error)}`,
          );
        }
      };
    }),
  );
}

export function thresholdCondition(
  sleepAt: Defaults["sleepAt"],
): SleepCondition {
  return ({ provider, reading, models }) => {
    const thresholds = sleepAt[provider];
    for (const name of ["fiveHour", "weekly"] as const) {
      const window = reading[name],
        threshold = thresholds[name];
      if (threshold && window && window.remainingPercent <= threshold)
        return [
          {
            reason: `${name} remaining ${window.remainingPercent}% (sleep at ${threshold}%)`,
          },
        ];
    }
    const threshold = thresholds.weekly;
    return threshold
      ? models.flatMap((model) => {
          const remaining = weeklyLeft(reading, model, provider);
          return remaining <= threshold
            ? [
                {
                  model,
                  reason: `weekly remaining ${remaining}% (sleep at ${threshold}%)`,
                },
              ]
            : [];
        })
      : [];
  };
}

export function allowedCondition(): SleepCondition {
  return ({ reading }) =>
    reading.allowed === false
      ? [{ reason: "provider reports ordinary usage not allowed" }]
      : [];
}
