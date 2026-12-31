// Owns the one forge request budget every loop shares: the forge and tracker wrapped so each call waits out the run's cooldown and rate-limit sleep. Leaves the sleep itself to rate-limit.ts.
import {
  classifyForgeError,
  type Cost,
  type Forge,
} from "../../../adapters/forge/index.ts";
import type { Tracker } from "../../../adapters/tracker/index.ts";
import type { RateLimit } from "./rate-limit.ts";

// What every budgeted call goes through.
interface Budget {
  // Whether the run has begun; before that a failed call just throws.
  retrying(): boolean;
  limit: RateLimit;
}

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

// Thrown when the run is stopped while a call waits on the shared budget; attend() treats it as an interruption.
export class BudgetStopped extends Error {
  constructor() {
    super("stopped while waiting for the forge budget");
  }
}

// Runs one call after the cooldown. A read refused for a rate limit sleeps to the reset, shared by every loop, and asks again.
// Any other failure, and every failure of a write, is passed on untouched.
async function budgetedCall<T>(
  budget: Budget,
  key: string,
  call: () => Promise<T>,
  charged: boolean,
  args: unknown[] = [],
): Promise<T> {
  const { retrying, limit } = budget;
  if (!retrying()) return await call();
  for (;;) {
    await limit.gate();
    // The account's shared budget sits in front of this run's own.
    if (charged && !(await limit.pay(cost(key, args), writes.has(key))))
      throw new BudgetStopped();
    try {
      return await call();
    } catch (error) {
      if (classifyForgeError(error) !== "rate-limit") throw error;
      if (writes.has(key)) {
        // Every run on the account still waits until the real reset.
        if (charged) await limit.holdAccount();
        throw error;
      }
      // The sleep sets the shared cooldown from the real reset.
      if (!(await limit.sleep(String((error as Error)?.message ?? error))))
        throw error;
    }
  }
}

function view<T extends object>(
  budget: Budget,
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
            (() =>
              budgetedCall(budget, key, async () => await close(), charged))
          );
        };
      if (typeof value === "function" && calls.has(key))
        return (...args: unknown[]) =>
          budgetedCall(
            budget,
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

// The forge and the tracker, sharing the run's budget.
export function budgeted(
  budget: Budget,
  forge: Forge,
  tracker: Tracker,
): { forge: Forge; tracker: Tracker } {
  const own = forge.tracker && view(budget, forge.tracker, trackerCalls);
  return {
    forge: view(budget, forge, forgeCalls, own),
    tracker:
      tracker === forge.tracker
        ? own!
        : // A tracker apart from the forge (local files) never reaches GitHub: the run's budget applies, the account's does not.
          view(budget, tracker, trackerCalls, undefined, false),
  };
}
