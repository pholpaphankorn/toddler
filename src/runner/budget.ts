// Owns the one forge request budget every loop shares: a forge or tracker wrapped so each call waits out the run's cooldown and rate-limit sleep. Leaves the sleep and backoff themselves to outage.ts.
import { guarded, type OutageDeps } from "./outage.ts";

// Every method of `target` (and of its `nested` objects) runs through the run's guarded call, keyed by loop and method;
// a rate limit started by any loop holds back every loop's next call, and the call is asked again after the reset.
export function budgeted<T extends object>(
  deps: OutageDeps,
  loop: string,
  target: T,
  nested: string[] = [],
): T {
  return new Proxy(target, {
    get(object, key) {
      const value = Reflect.get(object, key, object);
      if (typeof key !== "string") return value;
      if (typeof value === "function")
        return (...args: unknown[]) =>
          guarded(
            deps,
            `${loop} ${key}`,
            async () => await value.apply(object, args),
            true,
          );
      if (nested.includes(key) && value && typeof value === "object")
        return budgeted(deps, loop, value as object);
      return value;
    },
  });
}
