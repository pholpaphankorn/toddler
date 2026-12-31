// Owns the forge request budget shared by every run on one GitHub account: a REST and a GraphQL bucket, a shared cooldown and the live remaining count. Leaves the per-run budget to the runner's outage/ part.
import { setTimeout as sleepFor } from "node:timers/promises";
import { MachineStore } from "../../infrastructure/utils/index.ts";
import type { Command } from "../../infrastructure/utils/index.ts";

export type Bucket = "rest" | "graphql";
export type Cost = Partial<Record<Bucket, number>>;
// GitHub's rate-limit endpoint: what is left in each bucket, and when it refills (ms since epoch).
export type Live = Record<Bucket, { remaining: number; reset: number }>;

interface Saved {
  // Each charge with its time, kept for one interval: the cap holds over any rolling hour, not per fixed window.
  charges: ({ at: number } & Record<Bucket, number>)[];
  // Everything ever charged, so a live reading can tell what was spent since it.
  total: Record<Bucket, number>;
  cooldownUntil: number;
  // The last live reading, and what the local count was when it was taken.
  live?: { at: number; usedAt: Record<Bucket, number> } & Live;
}

export interface AccountBudgetOptions {
  store: MachineStore;
  account: string;
  caps: Record<Bucket, number>;
  live?: () => Promise<Live>;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<unknown>;
  log?: (line: string) => void;
  /** Told of each call charged, and of the first hold of each call. */
  onCharge?: (cost: Cost) => void;
  onHold?: () => void;
  /** One quota interval: GitHub's hour. */
  intervalMs?: number;
}

const buckets: Bucket[] = ["rest", "graphql"];

export class AccountBudget {
  private o: Required<
    Omit<AccountBudgetOptions, "live" | "onCharge" | "onHold">
  > &
    Pick<AccountBudgetOptions, "live" | "onCharge" | "onHold">;
  constructor(o: AccountBudgetOptions) {
    this.o = {
      now: Date.now,
      sleep: (ms, signal) =>
        sleepFor(ms, undefined, { signal }).catch((e) => {
          if (!signal?.aborted) throw e;
        }),
      log: (line) => console.log(line),
      intervalMs: 3_600_000,
      ...o,
    };
  }

  private get file() {
    return `forge-budget-${this.o.account.replace(/[^\w.-]/g, "_")}.json`;
  }

  // Waits until every bucket in `cost` can pay for it, then charges it. Returns false, uncharged, once `signal` fires.
  // `sleep` replaces the budget's own timer so the caller can keep working through a hold.
  async charge(
    cost: Cost,
    signal?: AbortSignal,
    sleep: (ms: number, signal?: AbortSignal) => Promise<unknown> = this.o
      .sleep,
  ): Promise<boolean> {
    for (const b of buckets)
      if ((cost[b] ?? 0) > this.o.caps[b])
        throw new Error(
          `a forge call costs ${cost[b]} ${b} requests, more than the ${b} budget of ${this.o.caps[b]} per hour (forgeBudget in the machine settings)`,
        );
    let logged = false;
    let fetched: Saved["live"];
    for (;;) {
      if (signal?.aborted) return false;
      const wait = await this.o.store.withLock(() =>
        this.tryCharge(cost, fetched),
      );
      if (wait === "live") {
        // Only when the reading is out of date: read it outside the lock, then ask again.
        fetched = await this.fetchLive();
        continue;
      }
      if (wait <= 0) {
        this.o.onCharge?.(cost);
        return true;
      }
      if (!logged) {
        logged = true;
        this.o.onHold?.();
        this.o.log(
          `[run] forge call held by the shared ${this.o.account} budget for ${Math.ceil(wait / 1000)} s`,
        );
      }
      await sleep(wait, signal);
    }
  }

  // A rate-limit reply from the forge holds every run's calls until `until`.
  async cooldown(until: number): Promise<void> {
    await this.o.store.update<Saved>(this.file, (s) => {
      const saved = this.fresh(s);
      return { ...saved, cooldownUntil: Math.max(saved.cooldownUntil, until) };
    });
  }

  private fresh(s: Saved | undefined): Saved {
    const since = this.o.now() - this.o.intervalMs;
    return {
      charges: (s?.charges ?? []).filter((c) => c.at > since),
      total: s?.total ?? { rest: 0, graphql: 0 },
      cooldownUntil: s?.cooldownUntil ?? 0,
      live: s?.live,
    };
  }

  private stale(saved: Saved | undefined, now: number): boolean {
    return (
      !!this.o.live &&
      (!saved?.live || now - saved.live.at >= this.o.intervalMs)
    );
  }

  // The live count is read at most once per quota interval, outside the lock so a slow endpoint holds no one else.
  private async fetchLive(): Promise<NonNullable<Saved["live"]>> {
    const now = this.o.now();
    const before = await this.o.store.read<Saved>(this.file);
    const usedAt = { ...this.fresh(before).total };
    try {
      return { at: now, usedAt, ...(await this.o.live!()) };
    } catch {
      // An unreadable endpoint leaves the local count in charge until the next interval.
      const open = { remaining: Infinity, reset: 0 };
      return { at: now, usedAt, rest: open, graphql: open };
    }
  }

  // Under the lock: 0 when charged, "live" when the live reading must be fetched first, else how long to wait.
  private tryCharge(cost: Cost, fetched?: Saved["live"]): number | "live" {
    const { store, caps, intervalMs } = this.o;
    const now = this.o.now();
    const saved = this.fresh(store.readLocked<Saved>(this.file));
    if (saved.cooldownUntil > now) {
      store.writeLocked(this.file, saved);
      return saved.cooldownUntil - now;
    }
    if (this.stale(saved, now)) {
      if (!fetched) return "live";
      saved.live = fetched;
    }
    let wait = 0;
    for (const b of buckets) {
      const need = cost[b] ?? 0;
      if (!need) continue;
      // Wait for enough of the hour's oldest charges to age out.
      let free = caps[b] - saved.charges.reduce((n, c) => n + c[b], 0);
      for (const c of saved.charges) {
        if (free >= need) break;
        free += c[b];
        if (free >= need) wait = Math.max(wait, c.at + intervalMs - now);
      }
      const live = saved.live;
      // Calls made since the reading come off what GitHub said was left.
      // A reading is spent once its bucket has refilled.
      if (
        live &&
        now < live[b].reset &&
        live[b].remaining - Math.max(0, saved.total[b] - live.usedAt[b]) < need
      )
        wait = Math.max(wait, live[b].reset - now, 1_000);
    }
    if (wait <= 0) {
      saved.charges.push({
        at: now,
        rest: cost.rest ?? 0,
        graphql: cost.graphql ?? 0,
      });
      for (const b of buckets) saved.total[b] += cost[b] ?? 0;
    }
    store.writeLocked(this.file, saved);
    return wait;
  }
}

// The budget for the GitHub account `gh` is logged in as, with GitHub's own rate-limit endpoint as the live count.
export async function githubAccountBudget(o: {
  store: MachineStore;
  caps: Record<Bucket, number>;
  gh: Command;
  cwd: string;
  onCharge?: (cost: Cost) => void;
  onHold?: () => void;
}): Promise<AccountBudget> {
  const api = (path: string) => o.gh("gh", ["api", path], { cwd: o.cwd });
  let account = "github";
  try {
    account = String(JSON.parse(await api("user")).login || account);
  } catch {}
  return new AccountBudget({
    store: o.store,
    account,
    caps: o.caps,
    onCharge: o.onCharge,
    onHold: o.onHold,
    live: async () => {
      const { resources } = JSON.parse(await api("rate_limit")) as {
        resources: Record<string, { remaining: number; reset: number }>;
      };
      const read = (r: { remaining: number; reset: number }) => ({
        remaining: r.remaining,
        reset: r.reset * 1000,
      });
      return { rest: read(resources.core), graphql: read(resources.graphql) };
    },
  });
}
