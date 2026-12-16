// Owns writing old stage logs and landing commits into the timing history as backfilled records. Leaves recording new events to timing.ts.
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { command } from "./process.ts";
import { Timing, toddlerVersion, type TimingLine } from "./timing.ts";

const LOG_NAME = /^issue-(\d+)-([a-z]+)-(.+)-(\d+)\.log$/;
const SUBJECT = /^Fix local issue (\d+): /;

// The first 64 KiB of a log, where the agent names its model.
function head(path: string): string {
  const fd = openSync(path, "r");
  try {
    const buffer = Buffer.alloc(65536);
    return buffer.toString("utf8", 0, readSync(fd, buffer, 0, 65536, 0));
  } finally {
    closeSync(fd);
  }
}

// The dedupe key of a line: what happened, to which issue, when.
const key = (line: Record<string, unknown>) =>
  [line.event, line.issue, line.at, line.role, line.provider].join("\0");

// Writes `picked`, `stage-start`, `stage-end` and `landed` lines, marked `backfilled`, for every issue landed by a
// "Fix local issue N:" commit. Safe to run again: a line already there is skipped, and so is an issue with lines of its own.
export async function backfillTiming(
  root: string,
  timingPath: string,
): Promise<{ issues: number; stages: number }> {
  const git = (...args: string[]) => command("git", args, { cwd: root });
  const have = new Set<string>();
  const own = new Set<number>();
  if (existsSync(timingPath))
    for (const text of readFileSync(timingPath, "utf8").split("\n")) {
      try {
        const line = JSON.parse(text) as TimingLine;
        if (line.backfilled) have.add(key(line));
        else if (line.issue !== undefined) own.add(line.issue);
      } catch {
        /* A blank or torn line is skipped. */
      }
    }

  const logs = new Map<number, string[]>();
  const dir = join(root, ".sandcastle/logs");
  if (existsSync(dir))
    for (const name of readdirSync(dir)) {
      const issue = Number(LOG_NAME.exec(name)?.[1]);
      if (issue) logs.set(issue, [...(logs.get(issue) ?? []), name]);
    }

  const lines: {
    event: string;
    issue: number;
    at: number;
    [field: string]: unknown;
  }[] = [];
  const landed = (
    await git("log", "--first-parent", "--format=%H%x09%ct%x09%s")
  )
    .split("\n")
    .filter(Boolean);
  const seen = new Set<number>();
  let issues = 0;
  let stages = 0;
  // Oldest first, so the history reads in time order.
  for (const row of landed.reverse()) {
    const [sha, seconds, subject] = row.split("\t");
    const issue = Number(SUBJECT.exec(subject)?.[1]);
    if (!issue || seen.has(issue) || own.has(issue)) continue;
    seen.add(issue);
    issues++;
    const rows = (await git("diff", "--numstat", `${sha}^`, sha))
      .split("\n")
      .filter(Boolean)
      .map((r) => r.split("\t"));
    // A binary file shows "-" for both counts.
    const sum = (at: number) =>
      rows.reduce((n, r) => n + (Number(r[at]) || 0), 0);
    let text = "";
    try {
      const file = (await git("ls-tree", "-r", "--name-only", `${sha}^`))
        .split("\n")
        .find((f) => f.includes(`/issues/${issue}-`));
      if (file) text = await git("show", `${sha}^:${file}`);
    } catch {
      /* An issue whose text is gone is still landed. */
    }
    const baseSha = await git("rev-parse", `${sha}^`);
    const found = (logs.get(issue) ?? [])
      .map((name) => {
        const [, , provider, role, start] = LOG_NAME.exec(name)!;
        const path = join(dir, name);
        const model = /"model"\s*:\s*"([^"]+)"/.exec(head(path))?.[1];
        return {
          provider,
          role,
          start: Number(start),
          end: statSync(path).mtimeMs,
          model: model ?? "unknown",
        };
      })
      .sort((a, b) => a.start - b.start);
    lines.push({
      event: "picked",
      issue,
      at: found[0]?.start ?? Number(seconds) * 1000,
      issueHash: createHash("sha256").update(text).digest("hex"),
      issueText: text,
      baseSha,
      version: toddlerVersion(),
    });
    for (const s of found) {
      stages++;
      const fields = { role: s.role, provider: s.provider, model: s.model };
      lines.push({ event: "stage-start", issue, at: s.start, ...fields });
      lines.push({ event: "stage-end", issue, at: s.end, ...fields });
    }
    lines.push({
      event: "landed",
      issue,
      at: Number(seconds) * 1000,
      baseSha,
      files: rows.length,
      added: sum(0),
      removed: sum(1),
    });
  }
  const timing = new Timing(timingPath);
  for (const { event, issue, at, ...fields } of lines) {
    if (have.has(key({ event, issue, at, ...fields }))) continue;
    timing.record(event, issue, { at, backfilled: true, ...fields });
  }
  return { issues, stages };
}
