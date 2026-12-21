// Owns writing old stage logs and landing commits into the timing history as backfilled records. Leaves recording new events to history.ts.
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
import { command } from "../../infrastructure/utils/index.ts";
import { localIssue } from "../../adapters/tracker/index.ts";
import { defaults, modelList } from "../config/index.ts";
import { Timing, toddlerVersion, type TimingLine } from "./history.ts";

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
// A picked or landed line happens once per issue, so its time is not part of the key.
const key = (line: Record<string, unknown>) =>
  (line.event === "picked" || line.event === "landed"
    ? [line.event, line.issue]
    : [line.event, line.issue, line.at, line.role, line.provider]
  ).join("\0");

// Codex logs hold no model name, so a log without one gets the role's default model for its provider.
function defaultModel(provider: string, role: string): string | undefined {
  const roles = defaults.roles as Record<
    string,
    { models: Record<string, string | string[]> }
  >;
  const setting = roles[role]?.models[provider];
  return setting === undefined ? undefined : modelList(setting)[0];
}

// Writes `picked`, `stage-start`, `stage-end` and `landed` lines, marked `backfilled`, for every issue with old stage logs
// that was landed by a "Fix local issue N:" commit. Safe to run again: a line already there is skipped (a stage by its
// issue, role, provider and the start in its log's name), and so is an issue with lines of its own. Returns what it wrote.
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
  // Oldest first, so the history reads in time order.
  for (const row of landed.reverse()) {
    const [sha, seconds, subject] = row.split("\t");
    const issue = Number(SUBJECT.exec(subject)?.[1]);
    if (!issue || seen.has(issue) || own.has(issue) || !logs.has(issue))
      continue;
    seen.add(issue);
    const rows = (await git("diff", "--numstat", `${sha}^`, sha))
      .split("\n")
      .filter(Boolean)
      .map((r) => r.split("\t"));
    // A binary file shows "-" for both counts.
    const sum = (at: number) =>
      rows.reduce((n, r) => n + (Number(r[at]) || 0), 0);
    let text = "";
    let hashed = { title: "", body: "" };
    let labels: string[] = [];
    let specText: string | undefined;
    try {
      const file = (await git("ls-tree", "-r", "--name-only", `${sha}^`))
        .split("\n")
        .find((f) => f.includes(`/issues/${issue}-`));
      if (file) {
        text = await command("git", ["show", `${sha}^:${file}`], {
          cwd: root,
          raw: true,
        });
        const parsed = localIssue(file.replace(/^.*?specs\//, ""), text);
        hashed = { title: parsed.title, body: parsed.body ?? "" };
        labels = parsed.labels;
        const specFile = file.replace(/\/issues\/[^/]+$/, "/spec.md");
        specText = await git("show", `${sha}^:${specFile}`).catch(
          () => undefined,
        );
      }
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
          end: Math.round(statSync(path).mtimeMs),
          model: model ?? defaultModel(provider, role) ?? "unknown",
        };
      })
      .sort((a, b) => a.start - b.start);
    lines.push({
      event: "picked",
      issue,
      at: found[0]?.start ?? Number(seconds) * 1000,
      issueHash: createHash("sha256")
        .update(`${hashed.title}\0${hashed.body}`)
        .digest("hex"),
      labels,
      issueText: text,
      ...(specText && { specText }),
      baseSha,
      version: toddlerVersion(),
    });
    for (const s of found) {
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
      changedFiles: (
        await git("diff", "--name-only", "--no-renames", "-z", `${sha}^`, sha)
      )
        .split("\0")
        .filter(Boolean),
      added: sum(0),
      removed: sum(1),
    });
  }
  const timing = new Timing(timingPath);
  let issues = 0;
  let stages = 0;
  // A stage-end follows its stage-start: if the start was already there, so was the end.
  let skipEnd = false;
  for (const { event, issue, at, ...fields } of lines) {
    if (event === "stage-end") {
      if (skipEnd) continue;
    } else if (have.has(key({ event, issue, at, ...fields }))) {
      skipEnd = event === "stage-start";
      continue;
    } else skipEnd = false;
    timing.record(event, issue, { at, backfilled: true, ...fields });
    if (event === "picked") issues++;
    if (event === "stage-start") stages++;
  }
  return { issues, stages };
}
