// Owns the agent rubric scores for new issues: validating them, caching them by rubric version and the similarity estimates they feed; leaves recording history to history.ts.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { Timing } from "./history.ts";
import { finishedIssues, similarIssues } from "./similar.ts";
import {
  joinPrompts,
  prompt,
  type Prompt,
} from "../../infrastructure/utils/index.ts";

export const RUBRIC_VERSION = "3";
// The tag of the block the scorer ends with.
const SCORE_TAG = "toddler-score";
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
  signal,
  rubricVersion = RUBRIC_VERSION,
}: {
  issue: number;
  text: string;
  timingPath: string;
  model: string;
  run: (prompt: Prompt, signal: AbortSignal) => Promise<string>;
  signal?: AbortSignal;
  rubricVersion?: string;
}) {
  let finished: ReturnType<typeof finishedIssues> = [];
  try {
    finished = finishedIssues(timingPath);
  } catch {
    /* History is optional. */
  }
  const shortlist = similarIssues(text, finished, issue).shortlist;
  const candidates = new Set(shortlist.map((n) => n.issue));
  const hash = createHash("sha256").update(text).digest("hex");
  let score: Score | undefined;
  let cached = false;
  try {
    if (existsSync(timingPath))
      for (const line of readFileSync(timingPath, "utf8").split("\n")) {
        try {
          const saved = JSON.parse(line);
          if (
            saved.event === "scored" &&
            saved.issue === issue &&
            saved.issueHash === hash &&
            saved.rubricVersion === rubricVersion
          ) {
            cached = true;
            score = parseScore(saved.score);
          }
        } catch {
          /* Ignore torn history lines. */
        }
      }
  } catch {
    /* History is optional. */
  }
  if (!cached) {
    let replied = false;
    const history = shortlist.map((n) => {
      const f = finished.find((f) => f.issue === n.issue)!;
      return {
        issue: f.issue,
        text: f.text,
        spec: f.specText,
        changedFiles: f.changedFiles,
      };
    });
    try {
      // Before any template read: an already-aborted call (no scorer available) skips scoring without touching prompts/.
      signal?.throwIfAborted();
      const definitions = [
        prompt("estimates/rules#complexity-1"),
        prompt("estimates/rules#complexity-2"),
        prompt("estimates/rules#complexity-3"),
        prompt("estimates/rules#complexity-4"),
        prompt("estimates/rules#complexity-5"),
      ];
      const examples = finished
        .filter((f) => f.issue !== issue && f.changedFiles?.length)
        .sort((a, b) => a.changedFiles!.length - b.changedFiles!.length);
      const anchors = [1, 2, 3, 4, 5].map((level) => {
        const example =
          finished.find((f) => f.issue !== issue && f.complexity === level) ??
          (examples.length
            ? examples[Math.round(((level - 1) * (examples.length - 1)) / 4)]
            : undefined);
        return {
          level,
          definition: definitions[level - 1],
          ...(example && {
            issue: example.issue,
            text: example.text,
            spec: example.specText,
            changedFiles: example.changedFiles,
          }),
        };
      });
      const task = joinPrompts(
        [
          prompt("estimates/instructions#score"),
          prompt("estimates/rules#score", {
            scoreTag: SCORE_TAG,
            count: Math.min(5, shortlist.length),
            data: JSON.stringify({
              issue: { issue, text },
              finished: history,
              anchors,
            }),
          }),
        ],
        " ",
      );
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 300_000);
      try {
        const callSignal = signal
          ? AbortSignal.any([signal, controller.signal])
          : controller.signal;
        callSignal.throwIfAborted();
        const aborted = new Promise<never>((_, reject) =>
          callSignal.addEventListener(
            "abort",
            () => reject(new Error("scoring timed out")),
            { once: true },
          ),
        );
        const reply = await Promise.race([
          Promise.resolve().then(() => run(task, callSignal)),
          aborted,
        ]);
        callSignal.throwIfAborted();
        replied = true;
        const json =
          reply.match(
            new RegExp(`<${SCORE_TAG}>\\s*([\\s\\S]*?)\\s*</${SCORE_TAG}>`),
          )?.[1] ?? reply.slice(reply.indexOf("{"), reply.lastIndexOf("}") + 1);
        score = parseScore(JSON.parse(json), candidates);
      } finally {
        clearTimeout(timer);
        controller.abort();
      }
    } catch {
      /* A failed or malformed response falls back to word overlap. */
    }
    if (replied)
      new Timing(timingPath).record("scored", issue, {
        issueHash: hash,
        rubricVersion,
        model,
        score: score ?? null,
      });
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
