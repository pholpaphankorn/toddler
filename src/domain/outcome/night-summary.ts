// Owns the one summary kept per local calendar day: quota reads, forge calls, sessions, waits and cleanup, for the machine and for each project. Leaves the run's own Markdown summary to summary.ts.
type Bucket = "rest" | "graphql";
import {
  loadMachineSettings,
  type MachineStore,
} from "../../infrastructure/utils/index.ts";
import type { CleanupReport } from "../../infrastructure/sandbox/index.ts";

export const waitReasons = [
  "quota back-off",
  "forge budget",
  "session cap",
  "memory pressure",
  "disk floor",
] as const;
export type WaitReason = (typeof waitReasons)[number];

export interface NightWait {
  reason: WaitReason;
  what: string;
  /** Local time of day, HH:MM:SS. */
  at: string;
  detail?: string;
}

// What happened for one scope (the machine, or one project).
export interface NightSection {
  quotaReads: Record<string, number>;
  forgeCalls: Record<Bucket, { calls: number; cost: number }>;
  sessions: number;
  waits: NightWait[];
  cleanup: {
    removed: { kind: string; path: string }[];
    kept: { kind: string; path: string }[];
  };
}

export interface Night {
  /** The local calendar day, YYYY-MM-DD. */
  date: string;
  machine: NightSection;
  projects: Record<string, NightSection>;
}

const pad = (n: number) => String(n).padStart(2, "0");
// Local calendar day: the day changes at local midnight, not UTC midnight.
export const localDay = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const localTime = (ms: number) => {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};

export const nightFile = (day: string) => `night-${day}.json`;

const emptySection = (): NightSection => ({
  quotaReads: {},
  forgeCalls: {
    rest: { calls: 0, cost: 0 },
    graphql: { calls: 0, cost: 0 },
  },
  sessions: 0,
  waits: [],
  cleanup: { removed: [], kept: [] },
});

export type NightEvent =
  | { quotaRead: string }
  | { forge: Partial<Record<Bucket, number>> }
  | { session: string }
  | { wait: WaitReason; what: string; detail?: string }
  | { cleanup: CleanupReport };

function apply(s: NightSection, e: NightEvent, at: number) {
  if ("quotaRead" in e)
    s.quotaReads[e.quotaRead] = (s.quotaReads[e.quotaRead] ?? 0) + 1;
  else if ("forge" in e) {
    for (const [b, cost] of Object.entries(e.forge) as [Bucket, number][])
      if (cost) {
        s.forgeCalls[b].calls++;
        s.forgeCalls[b].cost += cost;
      }
  } else if ("session" in e) s.sessions++;
  else if ("wait" in e)
    s.waits.push({
      reason: e.wait,
      what: e.what,
      at: localTime(at),
      ...(e.detail && { detail: e.detail }),
    });
  else {
    for (const l of e.cleanup.removed)
      s.cleanup.removed.push({ kind: l.kind, path: l.path });
    // A kept worktree is reported again by each later pass; it is listed once.
    for (const l of e.cleanup.needsDecision)
      if (!s.cleanup.kept.some((k) => k.path === l.path))
        s.cleanup.kept.push({ kind: l.kind, path: l.path });
  }
}

// Writes events into today's file in the machine folder. Recording never breaks a run: a failed write is logged and dropped.
export class NightLog {
  private store: MachineStore;
  readonly project: string;
  private now: () => number;
  constructor(
    store: MachineStore,
    project: string,
    now: () => number = Date.now,
  ) {
    this.store = store;
    this.project = project;
    this.now = now;
  }

  async record(event: NightEvent): Promise<void> {
    const at = this.now();
    const date = localDay(at);
    try {
      await this.store.update<Night>(nightFile(date), (cur) => {
        const night = cur ?? { date, machine: emptySection(), projects: {} };
        apply(night.machine, event, at);
        apply((night.projects[this.project] ??= emptySection()), event, at);
        return night;
      });
    } catch (error) {
      console.error(`[night] not recorded: ${(error as Error).message}`);
    }
  }

  // The same, for callers that cannot wait.
  note(event: NightEvent): void {
    void this.record(event);
  }
}

export async function readNight(
  store: MachineStore,
  now: number = Date.now(),
): Promise<Night | undefined> {
  return store.read<Night>(nightFile(localDay(now)));
}

function renderSection(s: NightSection): string[] {
  const reads = Object.entries(s.quotaReads);
  const waits = new Map<string, number>();
  for (const w of s.waits) waits.set(w.reason, (waits.get(w.reason) ?? 0) + 1);
  return [
    `quota reads: ${reads.length ? reads.map(([p, n]) => `${p} ${n}`).join(", ") : "none"}`,
    `forge calls: rest ${s.forgeCalls.rest.calls} (${s.forgeCalls.rest.cost} requests), graphql ${s.forgeCalls.graphql.calls} (${s.forgeCalls.graphql.cost} points)`,
    `sessions started: ${s.sessions}`,
    `waits: ${waits.size ? [...waits].map(([r, n]) => `${r} ${n}`).join(", ") : "none"}`,
    `cleanup: removed ${s.cleanup.removed.length}, kept ${s.cleanup.kept.length}`,
  ];
}

// Plain lines for the doctor command and the morning read.
export function renderNight(night: Night | undefined, day: string): string[] {
  if (!night) return [`${day}: nothing recorded yet`];
  const lines = [
    `${night.date}`,
    ...renderSection(night.machine).map((l) => `  machine ${l}`),
  ];
  for (const [name, s] of Object.entries(night.projects)) {
    lines.push(...renderSection(s).map((l) => `  ${name} ${l}`));
    for (const w of s.waits)
      lines.push(`  ${name} wait ${w.at} ${w.reason}: ${w.what}`);
    for (const c of s.cleanup.removed)
      lines.push(`  ${name} cleanup removed ${c.kind}: ${c.path}`);
    for (const c of s.cleanup.kept)
      lines.push(`  ${name} cleanup kept ${c.kind}: ${c.path}`);
  }
  return lines;
}

export function renderLimits(dir?: string): string {
  const m = loadMachineSettings(dir);
  return `forge budget rest ${m.forgeBudget.rest}/h, graphql ${m.forgeBudget.graphql}/h; session cap ${m.sessionCap}; disk floor ${m.diskFloorGb} GB`;
}
