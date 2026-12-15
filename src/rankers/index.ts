// Owns loading rankers (built-in or project module) and the Ranker contract; the built-in rankers' logic lives in their own files.
import { type Defaults, type Provider } from "../config/index.ts";
import type { Reading } from "../quota/reading.ts";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export type Ranker = (input: {
  candidates: {
    provider: Provider;
    model: string;
    reading: Reading;
    running: number;
  }[];
}) => Provider[];

export const builtinRankers = ["balanced", "most-quota"];

export class RankingError extends Error {}

export async function loadRanker(
  root: string,
  config: Defaults,
): Promise<Ranker> {
  const name = config.ranking;
  let ranker: Ranker;
  try {
    const url = builtinRankers.includes(name)
      ? new URL(`./${name}.ts`, import.meta.url)
      : pathToFileURL(resolve(root, name));
    const module = await import(url.href);
    if (typeof module.default !== "function")
      throw new Error("default export must be a function");
    ranker = module.default;
  } catch (error) {
    throw new RankingError(
      `Ranking module ${name}: ${(error as Error).message}`,
    );
  }
  return (input) => {
    const expected = input.candidates.map(({ provider }) => provider);
    try {
      const result = ranker(input);
      if (result instanceof Promise) void result.catch(() => {});
      if (
        !Array.isArray(result) ||
        result.length !== expected.length ||
        new Set(result).size !== expected.length ||
        result.some((provider) => !expected.includes(provider))
      )
        throw new Error(
          "must return a permutation of candidate providers synchronously",
        );
      return result;
    } catch (error) {
      throw new RankingError(
        `Ranking module ${name}: ${String((error as Error)?.message ?? error)}`,
      );
    }
  };
}
