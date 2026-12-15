import { codexAdapter } from "./codex/index.ts";
import { claudeAdapter } from "./claude.ts";
export const providerAdapters = {
  codex: codexAdapter(),
  claude: claudeAdapter(),
};
export type ProviderAdapters = typeof providerAdapters;
