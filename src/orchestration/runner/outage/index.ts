// Owns the run's dealings with a forge that may fail: the forge and tracker every part calls, and what a failed call leads to. Leaves being offline to offline.ts, rate limits to rate-limit.ts, backoff to failures.ts, the shared request budget to budget.ts, and what a failure ends to loop/.
import { connect, type Forge } from "../../../adapters/forge/index.ts";
import type { Tracker } from "../../../adapters/tracker/index.ts";
import type { RunEnd } from "../../../domain/outcome/index.ts";
import { command, type Command } from "../../../infrastructure/utils/index.ts";
import type { Scheduler } from "../../scheduler/index.ts";
import type { Control } from "../control/index.ts";
import type { Project } from "../project/index.ts";
import { budgeted } from "./budget.ts";
import { createFailures, type FillReadFailed } from "./failures.ts";
import { createOffline } from "./offline.ts";
import { createRateLimit, type Account } from "./rate-limit.ts";

export { BudgetStopped } from "./budget.ts";
export { FillReadFailed, ForgeAuthError } from "./failures.ts";
export { httpsProbe } from "./offline.ts";
export type { Account } from "./rate-limit.ts";

// A `key` names one call, such as "comments #7": each backs off on its own.
export interface Outage {
  // Every call on these waits out a rate limit and is paid for from the shared budget.
  readonly forge: Forge;
  readonly tracker: Tracker;
  // From now on failed calls sleep, back off and are asked again; before it, and always on a local forge, they just throw.
  begin(): void;
  // Asks for something a whole pass needs; throws FillReadFailed when it fails.
  read<T>(key: string, call: () => Promise<T>): Promise<T>;
  // Asks for something one issue needs; undefined while it backs off, or with `wait` stays until it is answered.
  guarded<T>(
    key: string,
    call: () => Promise<T>,
    wait?: boolean,
  ): Promise<T | undefined>;
  // Notes a failed call: sleeps a rate limit and answers 0, else answers how long (ms) it backs off. An expired login or an hour of failing throws.
  failed(key: string, error: unknown): Promise<number>;
  // What a failed read() means for the pass: begin it again, or carry on without the answer.
  readFailed(error: FillReadFailed): Promise<"start-over" | "backing-off">;
  // The call under that key worked again.
  recovered(key: string): void;
  backingOff(key: string): boolean;
  // Whether a read the fill needs is still waiting out its backoff.
  fillBackingOff(now: number): boolean;
  // When the soonest backed-off call may run again (possibly already), if one is owed a retry: a backoff that ends after `since`.
  retryAt(since: number): number | undefined;
  isOffline(): boolean;
  // After any failure: whether the forge cannot be reached. If so, the run is offline from now on.
  offlineAfter(error: unknown): Promise<boolean>;
  // Resolves once online, or when the run is stopped.
  waitOnline(): Promise<void>;
  // Resolves once online with no rate-limit sleep running.
  waitOpen(): Promise<void>;
  // Waits `ms`, or until a stop or `signal`, while quota polling carries on.
  waitPolling(ms: number, signal?: AbortSignal): Promise<void>;
  report(): Pick<RunEnd, "offlineMs" | "rateLimitedMs">;
  // The run ended: an outage still running closes its timing record.
  end(): void;
}

export interface RemoteInputs {
  // Default: the ones the config names.
  tracker?: Tracker;
  forge?: Forge;
  // Whether the forge's host answers; none for forge `none`, which has nothing to probe.
  probe?: () => Promise<boolean>;
  // The account's forge budget shared with other runs.
  account?: Account;
  // Runs the forge's own command line tool, also asked when a rate limit resets.
  gh?: Command;
}

export function createOutage({
  project,
  control,
  scheduler,
  remote = {},
}: {
  project: Project;
  control: Control;
  scheduler: Pick<Scheduler, "nextPollAt" | "poll">;
  remote?: RemoteInputs;
}): Outage {
  const { root, config, gitCommand } = project;
  const { probe, account, gh = command } = remote;
  const offline = createOffline({ project, control, probe });
  const limit = createRateLimit({ project, control, scheduler, gh, account });
  const { retrying, ...failures } = createFailures({
    project,
    control,
    offline,
    limit,
  });
  const connected = connect(root, config, gitCommand, gh);
  return {
    ...budgeted(
      { retrying, limit },
      remote.forge ?? connected.forge,
      remote.tracker ?? connected.tracker,
    ),
    ...failures,
    ...offline,
    waitOpen: async () => {
      await offline.waitOnline();
      await limit.gate();
    },
    waitPolling: limit.waitPolling,
    report: () => ({ ...offline.report(), ...limit.report() }),
  };
}
