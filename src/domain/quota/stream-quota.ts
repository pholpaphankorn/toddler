// Owns quota read from rate-limit events in a provider's stage streams, shared by every run on the machine. Leaves reading provider usage to quota/reading.ts.
// Initialize the registry first to avoid the quota/provider import cycle.
import "../../adapters/providers/index.ts";
import type { MachineStore } from "../../infrastructure/utils/index.ts";
import type { Provider } from "../config/index.ts";
import { claudeStreamReading } from "../../adapters/providers/claude/index.ts";
import type { Reading } from "./index.ts";
import type { StreamLimit } from "../../adapters/providers/index.ts";

interface Saved {
  // The latest event of each limit type.
  limits: Record<string, StreamLimit>;
  // Set when the last stage ended with no readable event: the CLI version it ran.
  blind?: string;
}
// Quota read from the rate-limit events in a provider's stage streams, shared by every run on the machine.
// Used when the usage endpoint refuses the login (a setup token); unknown until a stage has shown an event.
export class StreamQuota {
  private store: MachineStore;
  constructor(store: MachineStore) {
    this.store = store;
  }
  private name = (provider: Provider) => `quota-stream-${provider}.json`;
  // Called after each stage with the events it showed; `version` names the CLI when none was readable.
  async record(
    provider: Provider,
    limits: StreamLimit[],
    version: () => Promise<string>,
  ): Promise<void> {
    const blind = limits.length
      ? undefined
      : await version().catch(() => "unknown version");
    await this.store.update<Saved>(this.name(provider), (current) => {
      // A stage with no event leaves quota unknown: the earlier limits are dropped, not reused.
      if (blind !== undefined) return { limits: {}, blind };
      const next: Saved = { limits: { ...current?.limits } };
      for (const limit of limits) next.limits[limit.type] = limit;
      return next;
    });
  }
  // Doctor's warning when the last stage showed no event, naming the CLI version.
  async warning(provider: Provider): Promise<string | undefined> {
    const blind = (await this.saved(provider))?.blind;
    return blind === undefined
      ? undefined
      : `WARN ${provider} quota: the last stage showed no rate_limit_event (Claude Code ${blind}); a Claude Code update may have renamed it. Quota stays unknown and Claude runs quota-blind.`;
  }
  saved(provider: Provider): Promise<Saved | undefined> {
    return this.store.read<Saved>(this.name(provider));
  }
  // undefined while no stage has shown an event.
  async reading(
    provider: Provider,
    now = Date.now(),
  ): Promise<Reading | undefined> {
    const limits = Object.values((await this.saved(provider))?.limits ?? {});
    return limits.length ? claudeStreamReading(limits, now) : undefined;
  }
}
