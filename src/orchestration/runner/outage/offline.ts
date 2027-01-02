// Owns the time the forge cannot be reached: noticing it, the one shared wait until it answers again and how long it lasted. Leaves what a failure does while online to failures.ts.
import type { Control } from "../control/index.ts";
import type { Project } from "../project/index.ts";

const PROBE_EVERY_MS = 5 * 60_000;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

// One no-auth HTTPS request: any HTTP response, an error status included, means the host is reachable.
export const httpsProbe = (host: string) => async (): Promise<boolean> => {
  try {
    await fetch(`https://${host}`, {
      method: "HEAD",
      signal: AbortSignal.timeout(10_000),
    });
    return true;
  } catch {
    return false;
  }
};

export type Offline = ReturnType<typeof createOffline>;

export function createOffline({
  project: { clock, timing },
  control,
  probe,
}: {
  project: Pick<Project, "clock" | "timing">;
  control: Control;
  probe?: () => Promise<boolean>;
}) {
  // Set while the forge is unreachable; the time it went away.
  let since: number | undefined;
  let span: ((more?: Record<string, unknown>) => void) | undefined;
  let pastMs = 0;
  let waiting: Promise<void> | undefined;

  // After a failed network call or stage: true when the forge is unreachable, and the run goes offline.
  async function offlineAfter(error: unknown): Promise<boolean> {
    if (since !== undefined) return true;
    if (!probe || (await probe())) return false;
    if (since === undefined) {
      since = clock.now();
      span = timing?.span("offline");
      console.log(
        `[run] offline: ${String((error as Error)?.message ?? error).slice(0, 500)}`,
      );
    }
    return true;
  }
  // Resolves at once while online; offline, probes every 5 minutes until the forge answers (or the run is interrupted).
  function waitOnline(): Promise<void> {
    if (since === undefined) return Promise.resolve();
    const from = since;
    return (waiting ??= (async () => {
      let hours = 1;
      while (!control.stopped) {
        await clock.wait(PROBE_EVERY_MS, control.stopping);
        if (control.stopped) return;
        if (await probe!()) {
          const away = clock.now() - from;
          pastMs += away;
          since = undefined;
          span?.({ result: "online" });
          span = undefined;
          console.log(
            `[run] back online after ${Math.round(away / MINUTE_MS)} min`,
          );
          return;
        }
        while (clock.now() - from >= hours * HOUR_MS) {
          console.log(`[run] still offline after ${hours} h`);
          hours++;
        }
      }
    })().finally(() => (waiting = undefined)));
  }

  return {
    isOffline: () => since !== undefined,
    offlineAfter,
    waitOnline,
    // The run ended: an outage still running closes its timing span.
    end() {
      span?.({ result: "run ended" });
      span = undefined;
    },
    // The time offline so far, an outage still running included.
    report: () => ({
      offlineMs: pastMs + (since === undefined ? 0 : clock.now() - since),
    }),
  };
}
