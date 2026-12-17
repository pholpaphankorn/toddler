// Owns the machine-wide count of live agent and verify sessions and the stage wrapper that takes a slot per session. Leaves what a stage does to stage/.
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { MemoryGate } from "./memory-gate.ts";
import type { MachineStore } from "./machine.ts";
import type { StageRunner } from "./stage/index.ts";

const FILE = "sessions.json";
type Entry = { id: string; pid: number; started: string };

// One wait for a machine slot; `ms` is absent while it is still waiting.
export interface SlotWait {
  what: string;
  ms?: number;
  /** Set when the wait is for memory rather than a slot. */
  reason?: string;
}

export interface SessionCapOptions {
  store: MachineStore;
  /** Read at each attempt, so a settings change applies to the next start. */
  cap: () => number;
  pollMs?: number;
  now?: () => number;
  /** Holds new sessions while it names a reason; running sessions are not touched. */
  memory?: MemoryGate;
  /** Told of each session started and of each wait with its reason. */
  onStart?: (what: string) => void;
  onWait?: (
    what: string,
    reason: "session cap" | "memory pressure",
    detail?: string,
  ) => void;
}

// Live sessions of every run, in one file under the machine lock. Entries of dead processes do not count.
export class SessionCap {
  readonly waits: SlotWait[] = [];
  private held = new Set<string>();
  private store: MachineStore;
  private cap: () => number;
  private pollMs: number;
  private now: () => number;
  private memory?: MemoryGate;
  private onStart?: SessionCapOptions["onStart"];
  private onWait?: SessionCapOptions["onWait"];
  constructor(o: SessionCapOptions) {
    this.store = o.store;
    this.cap = o.cap;
    this.pollMs = o.pollMs ?? 200;
    this.now = o.now ?? Date.now;
    this.memory = o.memory;
    this.onStart = o.onStart;
    this.onWait = o.onWait;
  }

  // Waits for a free machine slot and returns the function that gives it back. Rejects when `signal` aborts first.
  async acquire(what: string, signal?: AbortSignal): Promise<() => void> {
    const { pid, pids } = this.store;
    const id = randomUUID();
    const started = (await pids.startTime(pid)) ?? "";
    let wait: SlotWait | undefined;
    const t0 = this.now();
    let delay = this.pollMs;
    for (;;) {
      signal?.throwIfAborted();
      const reason = await this.memory?.();
      if (reason) {
        if (!wait) {
          wait = { what, reason };
          this.waits.push(wait);
          this.onWait?.(what, "memory pressure", reason);
        } else if (!wait.reason) wait.reason = reason;
        await sleep(delay, undefined, { signal }).catch(() => {});
        delay = Math.min(delay * 2, this.pollMs * 10);
        continue;
      }
      const got = await this.store.withLock(async () => {
        const live: Entry[] = [];
        const times = new Map<number, string | undefined>();
        for (const e of this.store.readLocked<Entry[]>(FILE) ?? []) {
          if (!times.has(e.pid)) times.set(e.pid, await pids.startTime(e.pid));
          const now = times.get(e.pid);
          if (now !== undefined && (!e.started || now === e.started))
            live.push(e);
        }
        const free = live.length < this.cap();
        if (free) live.push({ id, pid, started });
        this.store.writeLocked(FILE, live);
        return free;
      });
      if (got) break;
      if (!wait) {
        wait = { what };
        this.waits.push(wait);
        this.onWait?.(what, "session cap");
      }
      await sleep(delay, undefined, { signal }).catch(() => {});
      delay = Math.min(delay * 2, this.pollMs * 10);
    }
    if (wait) wait.ms = this.now() - t0;
    this.onStart?.(what);
    this.held.add(id);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      // A failed write leaves the id held, so releaseAll tries again.
      this.drop([id]).then(
        () => this.held.delete(id),
        () => {},
      );
    };
  }

  private drop(ids: string[]) {
    return this.store.update<Entry[]>(FILE, (cur) =>
      (cur ?? []).filter((e) => !ids.includes(e.id)),
    );
  }

  // A stop: every slot this run still holds goes back.
  async releaseAll() {
    const mine = [...this.held];
    this.held.clear();
    await this.drop(mine);
  }
}

// The stage with a machine slot held for each verify run and scoring; the runner takes one for each agent stage itself, before its own pre-stage steps.
export function capSessions(stage: StageRunner, cap: SessionCap): StageRunner {
  const inSlot = async <T>(
    what: string,
    signal: AbortSignal | undefined,
    fn: () => Promise<T>,
  ): Promise<T> => {
    const release = await cap.acquire(what, signal);
    try {
      return await fn();
    } finally {
      release();
    }
  };
  return {
    ...(stage.score && {
      score: (sha, provider, model, prompt, signal) =>
        inSlot("scoring", signal, () =>
          stage.score!(sha, provider, model, prompt, signal),
        ),
    }),
    run: (request) => stage.run(request),
    ...(stage.replay && {
      replay: (...args: Parameters<NonNullable<StageRunner["replay"]>>) =>
        stage.replay!(...args),
    }),
    verify: (job, sha, signal, ready) =>
      inSlot(`#${job.number} verify`, signal, () =>
        stage.verify(job, sha, signal, ready),
      ),
  };
}
