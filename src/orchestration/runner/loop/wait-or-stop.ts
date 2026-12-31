// Owns carrying out what was decided after a pass: going again, waiting for running work, a retry or quota, or stopping. Leaves the decision to decide-next.ts and when to poll or wake to the scheduler.
import type { StopReason } from "../../../domain/outcome/index.ts";
import type { Next } from "./decide-next.ts";
import type { Pass } from "./get-ready.ts";
import type { LoopRun } from "./record.ts";

// Answers why the run stops, when it does.
export async function waitOrStop(
  loop: LoopRun,
  pass: Pass,
  next: Next,
): Promise<StopReason | undefined> {
  const { control } = loop;
  const { clock } = loop.project;
  switch (next.do) {
    case "again":
      return undefined;
    case "work":
      await waitForWork(loop, pass);
      return undefined;
    case "wait":
      await clock.wait(Math.max(0, next.until - clock.now()), control.stopping);
      return undefined;
    case "sleep":
      await sleep(loop, next.until, next.detail);
      return control.stopped
        ? { kind: "interrupted-while-sleeping" }
        : undefined;
    case "stop":
      if (next.say) console.log(next.say);
      return next.stop;
  }
}

// The one wait while something is busy: a slot or landing finishing, a backed-off call's retry, or the quota poll falling due.
async function waitForWork(loop: LoopRun, pass: Pass): Promise<void> {
  const { control, activity, outage } = loop;
  const { clock } = loop.project;
  const { scheduler } = loop.agents;
  // Idle except for a role session: the run waits for role work, then checks the backlog again.
  const roleWaitFrom =
    activity.finding && activity.busy === 1 ? clock.now() : undefined;
  const cancel = new AbortController();
  const timer = (at: number, name: string) =>
    clock
      .wait(
        Math.max(0, at - clock.now()),
        AbortSignal.any([control.stopping, cancel.signal]),
      )
      .then(() => name);
  const waits: Promise<unknown>[] = [...loop.inflight];
  // Re-armed every pass for the time left, so a wait that ends early still polls.
  // After an interrupt only in-flight work is awaited; an aborted wait would return at once and spin.
  const due = scheduler.nextPollAt();
  if (due !== undefined && !control.stopped) waits.push(timer(due, "poll"));
  // A backed-off issue or poll is retried on time, whatever else is running.
  const retry = outage.retryAt(pass.from);
  if (retry !== undefined && !control.stopped)
    waits.push(timer(retry, "retry"));
  const woke = await Promise.race(waits);
  cancel.abort();
  if (roleWaitFrom !== undefined) loop.roleWaitMs += clock.now() - roleWaitFrom;
  if (woke === "poll" && !control.stopped && clock.now() >= due!)
    await scheduler.poll();
}

// Sleeps until quota is due back or an interrupt, and counts the time slept.
async function sleep(
  loop: LoopRun,
  until: number,
  detail: string,
): Promise<void> {
  const { control } = loop;
  const { clock, timing } = loop.project;
  console.log(`[run] ${loop.sleptMs > 0 ? "still " : ""}${detail}`);
  const from = clock.now();
  const asleep = timing?.span("sleeping", undefined, { reason: detail });
  await clock.wait(Math.max(0, until - from), control.stopping);
  asleep?.({ result: control.stopped ? "interrupted" : "woke" });
  loop.sleptMs += clock.now() - from;
  console.log("[run] woke");
}
