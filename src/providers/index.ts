// Owns the table of provider adapters. Leaves adapter details to other files.
import { codexAdapter } from "./codex/index.ts";
import { claudeAdapter } from "./claude/index.ts";
export const providerAdapters = {
  codex: codexAdapter(),
  claude: claudeAdapter(),
};
export type ProviderAdapters = typeof providerAdapters;
export * from "./adapter.ts";
export * from "./shared.ts";
