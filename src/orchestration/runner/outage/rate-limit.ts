// Owns the forge's rate limit: the one shared sleep until it resets, the gate held shut meanwhile, paying the account's shared budget, and waiting while quota polling carries on. Leaves which calls pay and are asked again to budget.ts and the budget's own numbers to the forge adapter.
import { forgeFacts, type Cost } from "../../../adapters/forge/index.ts";
import type { Command } from "../../../infrastructure/utils/index.ts";
import type { Scheduler } from "../../scheduler/index.ts";
import type { Control } from "../control/index.ts";
import type { Project } from "../project/index.ts";

const RESET_UNKNOWN_MS = 15 * 60_000;

// The account's forge budget shared with other runs.
export interface Account {
  charge(
    cost: Cost,
    signal?: AbortSignal,
    sleep?: (ms: number, signal?: AbortSignal) => Promise<unknown>,
  ): Promise<boolean>;
  cooldown(until: number): Promise<void>;
}

export type RateLimit = ReturnType<typeof createRateLimit>;

export function createRateLimit({
  project: { root, config, clock },
  control,
  scheduler,
  gh,
  account,
}: {
  project: Pick<Project, "root" | "config" | "clock">;
  control: Control;
  // Quota polling carries on inside a forge cooldown.
  scheduler: Pick<Scheduler, "nextPollAt" | "poll">;
  gh: Command;
  account?: Account;
}) {
  const { stopping } = control;
  // The sleep running now, shared by every caller; answers false when a stop cut it short.
  let limited: Promise<boolean> | undefined;
  let sleptMs = 0;

  // Sleeps `ms` inside a forge cooldown while quota polling carries on at its fixed interval.
  async function waitPolling(
    ms: number,
    signal: AbortSignal = stopping,
    // False for a wait only `signal` ends, such as a delivery a graceful stop lets finish.
    stoppable = true,
  ): Promise<void> {
    const deadline = clock.now() + ms;
    for (;;) {
      const due = control.stopped ? undefined : scheduler.nextPollAt();
      const until = due === undefined ? deadline : Math.min(deadline, due);
      await clock.wait(
        Math.max(0, until - clock.now()),
        stoppable ? AbortSignal.any([stopping, signal]) : signal,
      );
      if ((stoppable && stopping.aborted) || signal.aborted) return;
      if (due !== undefined && clock.now() >= due) await scheduler.poll();
      if (clock.now() >= deadline) return;
    }
  }
  // Resolves once no rate-limit sleep is running: no new forge call starts while the forge is limited.
  async function gate(): Promise<void> {
    while (limited) await limited;
  }
  // Pays for one forge call from the account's shared budget, waiting there when it must; false when a stop ended the wait.
  // A graceful stop lets a write finish, so only a forced stop ends its wait.
  async function pay(cost: Cost, write: boolean): Promise<boolean> {
    const paid = await account?.charge(
      cost,
      write ? control.forced : stopping,
      // Hold through the run's own wait so quota polling carries on, and count it as rate-limited time.
      async (ms, signal) => {
        const from = clock.now();
        await waitPolling(ms, signal, false);
        sleptMs += clock.now() - from;
      },
    );
    return paid !== false;
  }
  // When the forge's rate limit resets (from `gh api rate_limit`), or 15 min from now when that can't be read.
  // Every run on the account is held until then too.
  async function resetsAt(): Promise<number> {
    let reset = clock.now() + RESET_UNKNOWN_MS;
    if (forgeFacts[config.forge].rateLimitApi)
      try {
        const { resources } = JSON.parse(
          await gh("gh", ["api", "rate_limit"], { cwd: root }),
        ) as {
          resources: Record<string, { remaining: number; reset: number }>;
        };
        const ends = Object.values(resources)
          .filter((limit) => limit.remaining === 0)
          .map((limit) => limit.reset * 1000);
        if (ends.length) reset = Math.max(...ends);
      } catch {}
    await account?.cooldown(reset);
    return reset;
  }
  // Holds every other run on the account until the real reset, without sleeping here.
  async function holdAccount(): Promise<void> {
    if (account) await resetsAt();
  }
  // Sleeps until the forge's rate limit resets. Every caller gets the one promise itself, not a copy, so a budgeted call that was refused goes again before those held at the gate.
  function sleep(message: string): Promise<boolean> {
    return (limited ??= (async () => {
      const reset = await resetsAt();
      const from = clock.now();
      console.log(
        `[run] forge rate limited (${message}); sleeping until ${new Date(reset).toISOString()}`,
      );
      await waitPolling(Math.max(1000, reset - from));
      sleptMs += clock.now() - from;
      return !stopping.aborted;
    })().finally(() => (limited = undefined)));
  }

  return {
    gate,
    pay,
    holdAccount,
    sleep,
    waitPolling: (ms: number, signal?: AbortSignal) => waitPolling(ms, signal),
    // The time slept on rate limits and held on the account's budget.
    report: () => ({ rateLimitedMs: sleptMs }),
  };
}
