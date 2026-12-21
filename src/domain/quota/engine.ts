// Owns stop conditions, thresholds, the allowed check and reading validation; leaves reading providers to reading.ts and run-time stop state to index.ts.
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Defaults, Provider } from "../config/index.ts";
import { weeklyLeft, type Reading } from "./reading.ts";
import { validateUsage } from "../../infrastructure/utils/index.ts";

export { validateUsage };

export type StopCondition = (input: {
  provider: Provider;
  reading: Reading;
  models: string[];
}) => { reason: string; model?: string }[];
export class StopConditionError extends Error {}

export async function loadStopConditions(
  root: string,
  config: Defaults,
): Promise<StopCondition[]> {
  return Promise.all(
    config.stopConditions.map(async (name) => {
      let condition: StopCondition;
      try {
        const module = await import(pathToFileURL(resolve(root, name)).href);
        if (typeof module.default !== "function")
          throw new Error("default export must be a function");
        condition = module.default;
      } catch (error) {
        throw new StopConditionError(
          `Stop condition module ${name}: ${String((error as Error)?.message ?? error)}`,
        );
      }
      return (input) => {
        try {
          const result = condition(input);
          if (result instanceof Promise) void result.catch(() => {});
          if (
            !Array.isArray(result) ||
            Array.from(result).some(
              (stop) =>
                !stop ||
                typeof stop.reason !== "string" ||
                !stop.reason.trim() ||
                (stop.model !== undefined &&
                  !input.models.includes(stop.model)),
            )
          )
            throw new Error(
              "must return an array of stops with nonempty reasons and valid models synchronously",
            );
          return result;
        } catch (error) {
          throw new StopConditionError(
            `Stop condition module ${name}: ${String((error as Error)?.message ?? error)}`,
          );
        }
      };
    }),
  );
}

export function thresholdCondition(stopAt: Defaults["stopAt"]): StopCondition {
  return ({ provider, reading, models }) => {
    const thresholds = stopAt[provider];
    for (const name of ["fiveHour", "weekly"] as const) {
      const window = reading[name],
        threshold = thresholds[name];
      if (threshold && window && window.remainingPercent <= threshold)
        return [
          {
            reason: `${name} remaining ${window.remainingPercent}% (stop at ${threshold}%)`,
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
                  reason: `weekly remaining ${remaining}% (stop at ${threshold}%)`,
                },
              ]
            : [];
        })
      : [];
  };
}

export function allowedCondition(): StopCondition {
  return ({ reading }) =>
    reading.allowed === false
      ? [{ reason: "provider reports ordinary usage not allowed" }]
      : [];
}
