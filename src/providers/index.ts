// Owns the table of provider adapters. Leaves adapter details to other files.
// Each adapter is built once, on first use: an adapter imports the sandbox, which imports this table, so building them at load would read an adapter before its module finished.
import { codexAdapter } from "./codex/index.ts";
import { claudeAdapter } from "./claude/index.ts";

const once = <T>(make: () => T): (() => T) => {
  let built: T | undefined;
  return () => (built ??= make());
};
const codex = once(() => codexAdapter());
const claude = once(() => claudeAdapter());

export const providerAdapters = {
  get codex() {
    return codex();
  },
  get claude() {
    return claude();
  },
};
export type ProviderAdapters = typeof providerAdapters;
export * from "./adapter.ts";
export * from "./shared.ts";
