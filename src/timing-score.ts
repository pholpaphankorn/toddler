import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { Timing } from "./timing.ts";
import { finishedIssues, similarIssues } from "./timing-similar.ts";

export const RUBRIC_VERSION = "2";
export interface Score {
  similar: { issue: number; score: number }[];
  taskType: string;
  complexity: number;
  expectedFiles: number;
  expectedLines: number;
  openQuestions: number;
  riskyAreas: string[];
}

function parseScore(
  value: unknown,
  candidates?: Set<number>,
): Score | undefined {
  if (!value || typeof value !== "object") return;
  const s = value as Score;
  if (
    !Array.isArray(s.similar) ||
    s.similar.length > 5 ||
    (candidates !== undefined &&
      s.similar.length !== Math.min(5, candidates.size))
  )
    return;
  const ids = new Set<number>();
  for (const item of s.similar) {
    if (
      !item ||
      !Number.isInteger(item.issue) ||
      (candidates !== undefined && !candidates.has(item.issue)) ||
      ids.has(item.issue) ||
      !Number.isFinite(item.score) ||
      item.score < 0 ||
      item.score > 10
    )
      return;
    ids.add(item.issue);
  }
  if (
    ![
      "feature",
      "fix",
      "refactor",
      "test",
      "docs",
      "chore",
      "research",
    ].includes(s.taskType) ||
    !Number.isInteger(s.complexity) ||
    s.complexity < 1 ||
    s.complexity > 5 ||
    ![s.expectedFiles, s.expectedLines, s.openQuestions].every(
      (n) => Number.isInteger(n) && n >= 0,
    ) ||
    !Array.isArray(s.riskyAreas) ||
    !s.riskyAreas.every((x) => typeof x === "string")
  )
    return;
  return {
    similar: s.similar.map(({ issue, score }) => ({ issue, score })),
    taskType: s.taskType,
    complexity: s.complexity,
    expectedFiles: s.expectedFiles,
    expectedLines: s.expectedLines,
    openQuestions: s.openQuestions,
    riskyAreas: s.riskyAreas,
  };
}

export async function scoreSimilar({
  issue,
  text,
  timingPath,
  model,
  run,
  rubricVersion = RUBRIC_VERSION,
}: {
  issue: number;
  text: string;
  timingPath: string;
  model: string;
  run: (prompt: string, signal: AbortSignal) => Promise<string>;
  rubricVersion?: string;
}) {
  const finished = finishedIssues(timingPath);
  const shortlist = similarIssues(text, finished, issue).shortlist;
  const candidates = new Set(shortlist.map((n) => n.issue));
  const hash = createHash("sha256").update(text).digest("hex");
  let score: Score | undefined;
  if (existsSync(timingPath))
    for (const line of readFileSync(timingPath, "utf8").split("\n")) {
      try {
        const saved = JSON.parse(line);
        if (
          saved.event === "scored" &&
          saved.issue === issue &&
          saved.issueHash === hash &&
          saved.rubricVersion === rubricVersion &&
          saved.model === model
        )
          score = parseScore(saved.score);
      } catch {
        /* Ignore torn history lines. */
      }
    }
  if (!score) {
    const history = shortlist.map((n) => {
      const f = finished.find((f) => f.issue === n.issue)!;
      return {
        issue: f.issue,
        text: f.text,
        spec: f.specText,
        changedFiles: f.changedFiles,
      };
    });
    const anchors = [1, 2, 3, 4, 5].flatMap((level) => {
      const example = finished.find(
        (f) => f.issue !== issue && f.complexity === level,
      );
      return example
        ? [
            {
              level,
              issue: example.issue,
              text: example.text,
              spec: example.specText,
              changedFiles: example.changedFiles,
            },
          ]
        : [];
    });
    const prompt = `Read the issue and finished issues below. Do not modify files. Select the most similar issues, and assess complexity relative to the finished issues and complexity examples. Never estimate time. Return JSON only: {"similar":[{"issue":number,"score":0 to 10}],"taskType":"feature|fix|refactor|test|docs|chore|research","complexity":1 to 5,"expectedFiles":number,"expectedLines":number,"openQuestions":number,"riskyAreas":[string]}. Return ${Math.min(5, shortlist.length)} distinct similar issues.\n${JSON.stringify({ issue: { issue, text }, finished: history, anchors })}`;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 30_000);
      try {
        const aborted = new Promise<never>((_, reject) =>
          controller.signal.addEventListener(
            "abort",
            () => reject(new Error("scoring timed out")),
            { once: true },
          ),
        );
        score = parseScore(
          JSON.parse(
            await Promise.race([
              Promise.resolve().then(() => run(prompt, controller.signal)),
              aborted,
            ]),
          ),
          candidates,
        );
      } finally {
        clearTimeout(timer);
        controller.abort();
      }
      if (score)
        new Timing(timingPath).record("scored", issue, {
          issueHash: hash,
          rubricVersion,
          model,
          score,
        });
    } catch {
      /* A failed or malformed response falls back to word overlap. */
    }
  }
  const picks =
    score?.similar
      .slice()
      .sort((a, b) => b.score - a.score)
      .map((s) => s.issue) ?? [];
  const result = similarIssues(text, finished, issue, picks);
  const agentContributed = picks
    .slice(0, 3)
    .some((id) => finished.some((f) => f.issue === id && id !== issue));
  return {
    ...result,
    score,
    basis: agentContributed
      ? result.shortlist.some((n) => n.overlap > 0)
        ? "agent and word overlap"
        : "agent only"
      : "word overlap only",
  };
}
