// Owns the one forge request budget every loop shares: a forge or tracker wrapped so each call waits out the run's cooldown and rate-limit sleep. Leaves the sleep itself to outage.ts.
import { classifyForgeError, type Cost } from "../forge/index.ts";
import {
  gate,
  rateLimitReset,
  rateLimitSleep,
  waitPolling,
  type OutageDeps,
} from "./outage.ts";

// The methods that reach the forge (or the tracker) and always return a promise. The synchronous ones stay as they are.
const forgeCalls = new Set([
  "base",
  "deliver",
  "poll",
  "hasRequest",
  "openRequests",
  "setupLabels",
  "validatePushRemote",
]);
const trackerCalls = new Set([
  "issues",
  "blocked",
  "comments",
  "adultHistory",
  "knownIssues",
  "spec",
  "lineage",
  "writeFinding",
  "createFinding",
  "closeWontfixFollowUps",
  "discardFinding",
  "close",
]);

// Calls that change the forge or hand over work: they wait out a cooldown but are never asked again here, so an
// ambiguous failure cannot apply one twice. Their callers already decide what a failure means.
const writes = new Set([
  "deliver",
  "poll",
  "writeFinding",
  "createFinding",
  "closeWontfixFollowUps",
  "discardFinding",
  "close",
  "closeIssue",
]);

// Estimated cost of a call by bucket; any call not listed is one REST request.
// Paginated tracker reads cost one request per page, so they get a larger fixed estimate.
const PAGED: Cost = { rest: 5 };
const forgeCosts: Record<string, Cost | ((args: unknown[]) => Cost)> = {
  poll: { rest: 2, graphql: 1 },
  deliver: { rest: 3, graphql: 1 },
  openRequests: { graphql: 1 },
  hasRequest: { graphql: 1 },
  setupLabels: { rest: 10 },
  // Without a branch the default branch comes from `gh repo view`, which is GraphQL.
  base: (args) => (args[0] === undefined ? { graphql: 1 } : { rest: 1 }),
  spec: { graphql: 1 },
  closeIssue: { graphql: 1 },
  issues: PAGED,
  comments: PAGED,
  knownIssues: PAGED,
  adultHistory: PAGED,
  blocked: PAGED,
};

const cost = (key: string, args: unknown[]): Cost => {
  const c = forgeCosts[key] ?? { rest: 1 };
  return typeof c === "function" ? c(args) : c;
};

// Thrown when the run is stopped while a call waits on the shared budget; the runner treats it as an interruption.
export class BudgetStopped extends Error {
  constructor() {
    super("stopped while waiting for the forge budget");
  }
}

// Runs one call after the cooldown. A read refused for a rate limit sleeps to the reset, shared by every loop, and asks again.
// Any other failure, and every failure of a write, is passed on untouched.
async function budgetedCall<T>(
  deps: OutageDeps,
  key: string,
  call: () => Promise<T>,
  charged: boolean,
  args: unknown[] = [],
): Promise<T> {
  const account = charged ? deps.account : undefined;
  if (!deps.retrying) return await call();
  for (;;) {
    await gate(deps);
    // The account's shared budget sits in front of this run's own.
    // A graceful stop lets a write finish, so only a forced stop ends its wait.
    const paid = await account?.charge(
      cost(key, args),
      writes.has(key)
        ? (deps.deliverySignal ?? deps.stopping.signal)
        : deps.stopping.signal,
      // Hold through the run's own wait so quota polling carries on, and count it as rate-limited time.
      async (ms, signal) => {
        const from = deps.clock.now();
        await waitPolling(deps, ms, signal, false);
        deps.rateLimitedMs += deps.clock.now() - from;
      },
    );
    if (paid === false) throw new BudgetStopped();
    try {
      return await call();
    } catch (error) {
      if (classifyForgeError(error) !== "rate-limit") throw error;
      if (writes.has(key)) {
        // Every run on the account still waits until the real reset.
        if (account) await rateLimitReset(deps);
        throw error;
      }
      // The sleep below sets the shared cooldown from the real reset.
      await rateLimitSleep(deps, String((error as Error)?.message ?? error));
      if (deps.stopping.signal.aborted) throw error;
    }
  }
}

function view<T extends object>(
  deps: OutageDeps,
  target: T,
  calls: Set<string>,
  tracker?: object,
  charged = true,
): T {
  return new Proxy(target, {
    get(object, key) {
      const value = Reflect.get(object, key, object);
      if (typeof key !== "string") return value;
      if (key === "closeIssue" && typeof value === "function")
        return (...args: unknown[]) => {
          const close = value.apply(object, args) as
            (() => Promise<unknown>) | undefined;
          return (
            close &&
            (() => budgetedCall(deps, key, async () => await close(), charged))
          );
        };
      if (typeof value === "function" && calls.has(key))
        return (...args: unknown[]) =>
          budgetedCall(
            deps,
            key,
            async () => await value.apply(object, args),
            charged,
            args,
          );
      if (key === "tracker" && tracker) return tracker;
      return value;
    },
  });
}

export const budgetedTracker = <T extends object>(
  deps: OutageDeps,
  tracker: T,
  // False for a tracker that never reaches GitHub (local files): the run's budget applies, the account's does not.
  charged = true,
): T => view(deps, tracker, trackerCalls, undefined, charged);

// A forge (its own tracker included) whose forge-calling methods share the run's budget.
export const budgetedForge = <T extends object & { tracker?: object }>(
  deps: OutageDeps,
  forge: T,
): T =>
  view(
    deps,
    forge,
    forgeCalls,
    forge.tracker && budgetedTracker(deps, forge.tracker),
  );
