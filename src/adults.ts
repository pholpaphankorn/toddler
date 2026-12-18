// Owns the adult history: reading agent session files and the time an adult spent on an issue. Leaves the tracker and the timing records to other files.
import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AdultHistory } from "./tracker/index.ts";
import type { Timing } from "./timing.ts";
import type { Issue } from "./issues/index.ts";
import { providerAdapters } from "./providers/index.ts";

// Where the agent CLIs keep their sessions; only timestamps are read from them.
export interface SessionRoots {
  claude: string;
  codex: string;
}
export const homeSessions = (): SessionRoots => ({
  claude: providerAdapters.claude.sessionRoot(),
  codex: providerAdapters.codex.sessionRoot(),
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

// The first line of a file, read in chunks so a large session is not loaded for it.
function firstLine(file: string): string {
  const fd = openSync(file, "r");
  try {
    const buffer = Buffer.alloc(8192);
    let head = "";
    for (;;) {
      const n = readSync(fd, buffer, 0, buffer.length, null);
      if (!n) return head;
      head += buffer.toString("utf8", 0, n);
      const end = head.indexOf("\n");
      if (end >= 0) return head.slice(0, end);
    }
  } finally {
    closeSync(fd);
  }
}

// What a person or the agent said in one session line: user and assistant message text only, never tool calls or their output.
function messageText(entry: any): string {
  const parts: string[] = [];
  const blocks = (content: unknown) => {
    if (typeof content === "string") parts.push(content);
    else if (Array.isArray(content))
      for (const block of content)
        if (
          typeof block?.text === "string" &&
          ["text", "input_text", "output_text"].includes(block.type)
        )
          parts.push(block.text);
  };
  // Claude Code.
  if (entry?.type === "user" || entry?.type === "assistant")
    blocks(entry.message?.content);
  // Codex.
  const payload = entry?.payload;
  if (payload?.type === "message") blocks(payload.content);
  else if (
    payload?.type === "user_message" &&
    typeof payload.message === "string"
  )
    parts.push(payload.message);
  return parts.join("\n");
}

// Per issue, the timestamps (UTC ms) of the lines in this repository's (and its worktrees') Claude Code and Codex sessions whose message text mentions it.
// Every session file is read once for all the issues; nothing else of a line is kept.
export function sessionMentions(
  repos: string[],
  issues: number[],
  roots: SessionRoots,
): Map<number, number[]> {
  const wanted = new Set(issues);
  const times = new Map<number, number[]>(issues.map((n) => [n, []]));
  if (!wanted.size) return times;
  const quick = /(?:#|issue |local-|local issue )\d/i;
  const mention = /(?<![\w/])(?:#|issue |local-|local issue )(\d+)(?!\d)/gi;
  const scan = (file: string, belongs: (head: string) => boolean) => {
    try {
      if (!statSync(file).isFile()) return;
      // Only the first line says which repository a file belongs to; the rest is read only if it does.
      if (!belongs(firstLine(file))) return;
      const lines = readFileSync(file, "utf8").split("\n");
      for (const line of lines) {
        if (!quick.test(line)) continue;
        try {
          const entry = JSON.parse(line);
          const at = Date.parse(String(entry.timestamp));
          if (Number.isNaN(at)) continue;
          const found = new Set<number>();
          for (const match of messageText(entry).matchAll(mention))
            if (wanted.has(Number(match[1]))) found.add(Number(match[1]));
          for (const issue of found) times.get(issue)!.push(at);
        } catch {
          /* A torn line says nothing. */
        }
      }
    } catch {
      /* An unreadable file says nothing. */
    }
  };
  for (const repo of repos)
    for (const file of jsonl(
      join(roots.claude, repo.replace(/[^a-zA-Z0-9]/g, "-")),
    ))
      scan(file, () => true);
  const cwds = new Set(repos);
  for (const file of jsonl(roots.codex))
    scan(file, (head) => {
      try {
        return cwds.has(
          (JSON.parse(head) as { payload?: { cwd?: string } }).payload?.cwd ??
            "",
        );
      } catch {
        return false;
      }
    });
  for (const list of times.values()) list.sort((a, b) => a - b);
  return times;
}

// How long the person worked, and which source said so: sessions, then commits, then claim to close.
export function activeTime(
  mentions: number[],
  commits: number[],
  claimed: number | undefined,
  closed: number,
): { activeMs: number; source: string } | undefined {
  // A source that measures nothing (one mention, one commit, only long gaps) falls through to the next.
  let total = 0;
  for (let i = 1; i < mentions.length; i++) {
    const gap = mentions[i] - mentions[i - 1];
    if (gap < MAX_GAP) total += gap;
  }
  if (total > 0) return { activeMs: total, source: "sessions" };
  total = 0;
  let start = commits[0];
  for (let i = 1; i <= commits.length; i++)
    if (i === commits.length || commits[i] - commits[i - 1] >= SESSION_GAP) {
      total += commits[i - 1] - start;
      start = commits[i];
    }
  if (total > 0) return { activeMs: total, source: "commits" };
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
  // The repository and its worktrees, whose sessions all count; toddler's own worktrees do not.
  private async repos(): Promise<string[]> {
    const paths = [this.o.root];
    try {
      for (const line of (
        await this.o.git(["worktree", "list", "--porcelain"])
      ).split("\n")) {
        const path = /^worktree (.+)$/.exec(line)?.[1];
        if (path && !path.includes("/.sandcastle/") && !paths.includes(path))
          paths.push(path);
      }
    } catch {
      /* Just the repository. */
    }
    return paths;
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
    // Sessions are slow to read: one pass over them for every issue that needs it, and an unclaimed, still open issue is looked at every ten minutes.
    const scanning = entries.filter(
      (entry) =>
        this.o.sessions !== undefined &&
        !seen.get(entry.number)?.has("closed") &&
        (entry.closed !== undefined ||
          (!seen.get(entry.number)?.has("claimed") &&
            now() - (this.scanned.get(entry.number) ?? -Infinity) >=
              10 * MINUTE)),
    );
    const found = scanning.length
      ? sessionMentions(
          await this.repos(),
          scanning.map((entry) => entry.number),
          this.o.sessions!,
        )
      : new Map<number, number[]>();
    for (const entry of scanning)
      if (entry.closed === undefined) this.scanned.set(entry.number, now());
    for (const entry of entries) {
      const have = seen.get(entry.number) ?? new Map<string, number>();
      seen.set(entry.number, have);
      if (have.has("closed")) continue;
      if (!have.has("opened") && entry.opened !== undefined) {
        have.set("opened", entry.opened);
        timing.record("opened", entry.number, { at: entry.opened });
      }
      const closing = entry.closed !== undefined;
      const mentions = found.get(entry.number) ?? [];
      // Kept up while open, so a branch merged before the issue closes is not lost.
      const commits = await this.commits(
        entry.number,
        base,
        entry.opened ?? have.get("opened"),
      );
      let claimed: number | undefined;
      if (!have.has("claimed")) {
        // Anything from before the issue opened is another issue's.
        const from = entry.opened ?? have.get("opened") ?? 0;
        const sources: [string, number | undefined][] = [
          ["assignee", entry.assigned],
          ["session", mentions.find((at) => at >= from)],
          ["commit", commits.find((at) => at >= from)],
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
