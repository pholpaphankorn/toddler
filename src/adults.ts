import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AdultHistory } from "./tracker.ts";
import type { Timing } from "./timing.ts";
import type { Issue } from "./policy.ts";

// Where the agent CLIs keep their sessions; only timestamps are read from them.
export interface SessionRoots {
  claude: string;
  codex: string;
}
export const homeSessions = (): SessionRoots => ({
  claude: join(homedir(), ".claude/projects"),
  codex: join(homedir(), ".codex/sessions"),
});

const MINUTE = 60_000;
// Gaps between mentions below this are work; above it the person was away.
const MAX_GAP = 15 * MINUTE;
// Commits further apart than this belong to different sittings.
const SESSION_GAP = 120 * MINUTE;

function jsonl(root: string): string[] {
  if (!existsSync(root)) return [];
  try {
    return (readdirSync(root, { recursive: true }) as string[])
      .filter((file) => file.endsWith(".jsonl"))
      .map((file) => join(root, file));
  } catch {
    return [];
  }
}

// Timestamps (UTC ms) of the lines in this repository's Claude Code and Codex sessions that mention the issue.
// Nothing else of a line is kept.
export function sessionMentions(
  repo: string,
  issue: number,
  roots: SessionRoots,
): number[] {
  const mention = new RegExp(
    `(?<![\\w/])(?:#|issue |local-|local issue )${issue}(?!\\d)`,
    "i",
  );
  const claude = join(roots.claude, repo.replace(/[^a-zA-Z0-9]/g, "-"));
  const times: number[] = [];
  const scan = (file: string, belongs: (head: string) => boolean) => {
    try {
      if (!statSync(file).isFile()) return;
      const lines = readFileSync(file, "utf8").split("\n");
      if (!belongs(lines[0] ?? "")) return;
      for (const line of lines) {
        if (!mention.test(line)) continue;
        const at = Date.parse(
          String((JSON.parse(line) as { timestamp?: unknown }).timestamp),
        );
        if (!Number.isNaN(at)) times.push(at);
      }
    } catch {
      /* An unreadable file or a torn line says nothing. */
    }
  };
  for (const file of jsonl(claude)) scan(file, () => true);
  for (const file of jsonl(roots.codex))
    scan(file, (head) => {
      try {
        return (
          (JSON.parse(head) as { payload?: { cwd?: string } }).payload?.cwd ===
          repo
        );
      } catch {
        return false;
      }
    });
  return times.sort((a, b) => a - b);
}

// How long the person worked, and which source said so: sessions, then commits, then claim to close.
export function activeTime(
  mentions: number[],
  commits: number[],
  claimed: number | undefined,
  closed: number,
): { activeMs: number; source: string } | undefined {
  if (mentions.length) {
    let total = 0;
    for (let i = 1; i < mentions.length; i++) {
      const gap = mentions[i] - mentions[i - 1];
      if (gap < MAX_GAP) total += gap;
    }
    return { activeMs: total, source: "sessions" };
  }
  if (commits.length) {
    let total = 0;
    let start = commits[0];
    for (let i = 1; i <= commits.length; i++)
      if (i === commits.length || commits[i] - commits[i - 1] >= SESSION_GAP) {
        total += commits[i - 1] - start;
        start = commits[i];
      }
    return { activeMs: total, source: "commits" };
  }
  if (claimed !== undefined)
    return {
      activeMs: Math.max(0, closed - claimed),
      source: "claim-to-close",
    };
}

export interface AdultLogOptions {
  timing: Timing;
  root: string;
  // Host git in the repository.
  git: (args: string[]) => Promise<string>;
  branch: (issue: number) => string;
  // Undefined unless the project lets toddler read session timestamps.
  sessions?: SessionRoots;
  now: () => number;
}

// Notes when each adult issue was opened, claimed and closed, once each, in the timing history.
export class AdultLog {
  private o: AdultLogOptions;
  private seen?: Map<number, Map<string, number>>;
  // Per issue: when its sessions were last scanned, and the commits last seen on its branch.
  private scanned = new Map<number, number>();
  private lastCommits = new Map<number, number[]>();
  constructor(options: AdultLogOptions) {
    this.o = options;
  }
  // Which events the timing history already holds for the issue.
  recorded(issue: number): ReadonlySet<string> {
    const seen = (this.seen ??= this.o.timing.adultEvents());
    return new Set(seen.get(issue)?.keys());
  }
  private async log(issue: number, not: string): Promise<number[]> {
    try {
      return (
        await this.o.git([
          "log",
          "--format=%ct",
          this.o.branch(issue),
          "--not",
          not,
        ])
      )
        .split("\n")
        .filter(Boolean)
        .map((seconds) => Number(seconds) * 1000)
        .sort((a, b) => a - b);
    } catch {
      return []; // No such branch.
    }
  }
  // Epoch ms of each commit on the issue's branch that the base does not have. Once the branch is merged that is none, so the base as it stood when the issue opened is tried, then what was last seen.
  private async commits(
    issue: number,
    base: string,
    opened?: number,
  ): Promise<number[]> {
    let found = await this.log(issue, base);
    if (!found.length && opened !== undefined) {
      try {
        const before = (
          await this.o.git([
            "rev-list",
            "-1",
            `--before=${Math.floor(opened / 1000)}`,
            base,
          ])
        ).trim();
        if (before) found = await this.log(issue, before);
      } catch {
        /* No such base commit. */
      }
    }
    if (found.length) this.lastCommits.set(issue, found);
    return found.length ? found : (this.lastCommits.get(issue) ?? []);
  }
  // `history` comes from the issue files' git history; without it the open list stands in: first seen is opened, gone is closed.
  async note(
    open: Issue[],
    adultLabel: string,
    base: string,
    history?: AdultHistory[],
  ): Promise<void> {
    const { timing, now } = this.o;
    const seen = (this.seen ??= timing.adultEvents());
    const current = open.filter((issue) => issue.labels.includes(adultLabel));
    const entries: AdultHistory[] =
      history ??
      (() => {
        const list: AdultHistory[] = current.map((issue) => ({
          number: issue.number,
          opened: now(),
          assigned: issue.assignees?.length ? now() : undefined,
        }));
        const here = new Set(list.map((entry) => entry.number));
        for (const [number, events] of seen)
          if (!events.has("closed") && !here.has(number))
            list.push({ number, closed: now() });
        return list;
      })();
    for (const entry of entries) {
      const have = seen.get(entry.number) ?? new Map<string, number>();
      seen.set(entry.number, have);
      if (have.has("closed")) continue;
      if (!have.has("opened") && entry.opened !== undefined) {
        have.set("opened", entry.opened);
        timing.record("opened", entry.number, { at: entry.opened });
      }
      // Sessions are slow to scan: an unclaimed, still open issue is looked at every ten minutes.
      const closing = entry.closed !== undefined;
      const scan =
        this.o.sessions !== undefined &&
        (closing ||
          now() - (this.scanned.get(entry.number) ?? -Infinity) >= 10 * MINUTE);
      const mentions = scan
        ? sessionMentions(this.o.root, entry.number, this.o.sessions!)
        : [];
      if (scan && !closing) this.scanned.set(entry.number, now());
      // Kept up while open, so a branch merged before the issue closes is not lost.
      const commits = await this.commits(
        entry.number,
        base,
        entry.opened ?? have.get("opened"),
      );
      let claimed: number | undefined;
      if (!have.has("claimed")) {
        const sources: [string, number | undefined][] = [
          ["assignee", entry.assigned],
          ["session", mentions[0]],
          ["commit", commits[0]],
        ];
        const first = sources
          .filter(
            (source): source is [string, number] => source[1] !== undefined,
          )
          .sort((a, b) => a[1] - b[1])[0];
        if (first) {
          claimed = first[1];
          have.set("claimed", claimed);
          timing.record("claimed", entry.number, {
            at: first[1],
            source: first[0],
          });
        }
      }
      if (closing) {
        have.set("closed", entry.closed!);
        // Work after it closed is someone else's, and from before it opened is another issue's.
        const inside = (at: number) =>
          at <= entry.closed! && at >= (entry.opened ?? 0);
        const active = activeTime(
          mentions.filter(inside),
          commits.filter(inside),
          claimed ?? have.get("claimed"),
          entry.closed!,
        );
        timing.record("closed", entry.number, {
          at: entry.closed,
          ...active,
        });
      }
    }
  }
}
