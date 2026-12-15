import type { MachineStore } from "./machine.ts";
import type { Provider } from "./config.ts";
import { claudeStreamReading } from "./providers/claude.ts";
import type { Reading } from "./quota.ts";
import type { StreamLimit } from "./providers/shared.ts";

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
      const next: Saved = { limits: { ...current?.limits } };
      for (const limit of limits) next.limits[limit.type] = limit;
      if (blind !== undefined) next.blind = blind;
      return next;
    });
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
