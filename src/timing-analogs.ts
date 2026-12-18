// Owns the analog estimate: an agent picks the past issues most like a new one from a shortlist, and their GitHub pull requests give the estimate; leaves the agent call and the GitHub read to the caller.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Timing } from "./timing.ts";
import { percentile } from "./timing-model.ts";
import type { Finished, Neighbour } from "./timing-similar.ts";

interface Analog {
  url: string;
  why: string;
  files: number;
  added: number;
  removed: number;
  hours: number;
}
interface GithubPull {
  merged_at: string | null;
  created_at: string;
  changed_files: number;
  additions: number;
  deletions: number;
}

export async function analogEstimate(args: {
  issue: number;
  text: string;
  timingPath: string;
  finished: Finished[];
  pooled?: Finished[][];
  shortlist: Neighbour[];
  taskType: string;
  run: (prompt: string) => Promise<string>;
  github: (url: string) => Promise<GithubPull>;
}) {
  const {
    issue,
    text,
    timingPath,
    finished,
    pooled = [],
    shortlist,
    taskType,
    run,
    github,
  } = args;
  if (
    shortlist.filter((n) => n.overlap >= 0.2).length >= 3 &&
    finished.some((f) => f.issue !== issue && f.rubric?.taskType === taskType)
  )
    return;
  const usable = (f: Finished) =>
    f.added !== undefined &&
    f.removed !== undefined &&
    f.added + f.removed > 0 &&
    f.minutes > 0;
  let rows = finished.filter((f) => f.issue !== issue && usable(f));
  if (new Set(rows.map((f) => f.added! + f.removed!)).size < 2)
    rows = [...rows, ...pooled.flat().filter(usable)];
  const xs = rows.map((f) => Math.log(f.added! + f.removed!));
  const ys = rows.map((f) => Math.log(f.minutes));
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
  const my = ys.reduce((a, b) => a + b, 0) / ys.length;
  const variance = xs.reduce((a, x) => a + (x - mx) ** 2, 0);
  const slope =
    xs.reduce((a, x, i) => a + (x - mx) * (ys[i] - my), 0) / variance;
  if (rows.length < 2 || !variance) return;
  const hash = createHash("sha256").update(text).digest("hex");
  let candidates: Analog[] | undefined;
  try {
    for (const line of readFileSync(timingPath, "utf8").split("\n")) {
      try {
        const saved = JSON.parse(line);
        if (
          saved.event === "analogs" &&
          saved.issueHash === hash &&
          Array.isArray(saved.candidates)
        )
          candidates = saved.candidates;
      } catch {
        /* torn line */
      }
    }
  } catch {
    /* no history */
  }
  if (!candidates) {
    try {
      const reply = await run(
        `Search GitHub for up to five merged pull requests comparable to this issue in the same programming language as this project. Do not modify files. Return JSON only: [{"url":"https://github.com/owner/repo/pull/number","why":"similarity","files":number,"added":number,"removed":number,"hours":number}]. Issue: ${JSON.stringify(text)}`,
      );
      const json = reply.match(/\[[\s\S]*\]/)?.[0];
      const parsed = JSON.parse(json ?? "null");
      if (!Array.isArray(parsed)) return;
      candidates = parsed.slice(0, 5);
      new Timing(timingPath).record("analogs", issue, {
        issueHash: hash,
        candidates,
      });
    } catch {
      return;
    }
  }
  const analogs: Analog[] = [];
  const dropped: string[] = [];
  const seen = new Set<string>();
  for (const a of candidates!) {
    if (!a || typeof a.url !== "string") continue;
    if (
      !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d*$/.test(
        a.url,
      ) ||
      seen.has(a.url) ||
      typeof a.why !== "string" ||
      ![a.files, a.added, a.removed].every(
        (n) => Number.isSafeInteger(n) && n >= 0,
      )
    ) {
      dropped.push(a.url);
      continue;
    }
    seen.add(a.url);
    try {
      const p = await github(a.url);
      const hours =
        (Date.parse(p.merged_at ?? "") - Date.parse(p.created_at)) / 3600000;
      if (
        !p.merged_at ||
        !Number.isFinite(hours) ||
        hours < 0 ||
        p.changed_files !== a.files ||
        p.additions !== a.added ||
        p.deletions !== a.removed ||
        a.added + a.removed <= 0
      ) {
        dropped.push(a.url);
        continue;
      }
      analogs.push({ ...a, hours });
    } catch {
      dropped.push(a.url);
    }
  }
  if (!analogs.length)
    return { basis: "analogs" as const, analogs, dropped, minutes: undefined };
  const size = percentile(
    analogs.map((a) => a.added + a.removed),
    0.5,
  );
  return {
    basis: "analogs" as const,
    analogs,
    dropped,
    minutes: Math.exp(my + slope * (Math.log(size) - mx)),
  };
}
