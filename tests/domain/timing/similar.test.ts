import test from "node:test";
import assert from "node:assert/strict";
import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  finishedIssues,
  similarIssues,
} from "../../../src/domain/timing/similar.ts";

const MIN = 60000;
// A fixed history: issues 1-6 share fewer and fewer words with "cache invalidation widget"; the rest are unrelated. Every text also holds common words.
const SIMILAR = [
  "cache invalidation widget",
  "cache invalidation extra2",
  "cache widget extra3 alpha3",
  "cache extra4 beta4 gamma4",
  "invalidation extra5 delta5 eps5 zeta5",
  "widget extra6 eta6 theta6 iota6 kappa6 lambda6",
];
function history(count = 40) {
  const lines: object[] = [];
  for (let n = 1; n <= count; n++) {
    const text = `the and for ${n <= 6 ? SIMILAR[n - 1] : `unrelated${n} topic${n} filler${n}`}`;
    // The picked line as the live recorder writes it.
    lines.push({
      v: 1,
      event: "picked",
      issue: n,
      at: 0,
      issueHash: "h",
      issueText: text,
      labels: [],
      baseSha: "b",
      version: "1",
    });
    // Issue n takes n*10 minutes over two stages.
    lines.push({ event: "stage-start", issue: n, at: 0 });
    lines.push({ event: "stage-end", issue: n, at: n * 5 * MIN });
    lines.push({ event: "stage-start", issue: n, at: 100 * MIN });
    lines.push({ event: "stage-end", issue: n, at: (100 + n * 5) * MIN });
    lines.push({ event: "landed", issue: n, at: 200 * MIN });
  }
  // An unlanded issue is not finished.
  lines.push({ event: "picked", issue: 99, at: 0, issueText: "cache widget" });
  const path = join(mkdtempSync(join(tmpdir(), "toddler-similar-")), "t.jsonl");
  writeFileSync(
    path,
    lines.map((l) => JSON.stringify(l)).join("\n") + "\ntorn{",
  );
  return path;
}

test("the shortlist holds 30 finished issues, and the estimate averages the log minutes of the 5 closest", () => {
  const finished = finishedIssues(history());
  assert.equal(finished.length, 40);
  const got = similarIssues("cache invalidation widget", finished);
  assert.equal(got.shortlist.length, 30);
  // Only issues 1-6 share words; they rank by how much they share.
  const based = got.estimate!.basedOn;
  assert.deepEqual(
    based.map((n) => n.issue),
    [1, 2, 3, 5, 4], // 5 shares "invalidation", rarer than 4's "cache"
  );
  assert.ok(
    based.every(
      (n, i) => n.overlap > 0 && (i === 0 || n.overlap < based[i - 1].overlap),
    ),
  );
  const expected = Math.exp(
    based.reduce((s, n) => s + Math.log(n.issue * 10), 0) / 5,
  );
  assert.ok(Math.abs(got.estimate!.minutes - expected) < 1e-9);
  assert.deepEqual(
    based.map((n) => n.minutes),
    based.map((n) => n.issue * 10),
  );
});

test("the shortlist is every finished issue when fewer than 30 exist", () => {
  const got = similarIssues("cache widget", finishedIssues(history(12)));
  assert.equal(got.shortlist.length, 12);
});

test("an issue sharing no word with any finished issue gets no estimate, but still a shortlist", () => {
  const got = similarIssues("zzzz qqqq", finishedIssues(history()));
  assert.equal(got.estimate, undefined);
  assert.equal(got.shortlist.length, 30);
  assert.equal(similarIssues("cache", []).estimate, undefined);
});

test("agent picks and overlap neighbours both contribute to the log-minute estimate", () => {
  const got = similarIssues(
    "cache invalidation widget",
    finishedIssues(history()),
    undefined,
    [6, 5, 4],
  );
  const expected = Math.exp(
    (Math.log(60) +
      Math.log(50) +
      Math.log(40) +
      Math.log(10) +
      Math.log(20) +
      Math.log(30) +
      Math.log(50) +
      Math.log(40)) /
      8,
  );
  assert.ok(Math.abs(got.estimate!.minutes - expected) < 1e-9);
});

test("scores are stored and reused until issue text or rubric changes", async () => {
  const { scoreSimilar } = await import("../../../src/domain/timing/score.ts");
  const path = history(6);
  let calls = 0;
  const score = {
    similar: [1, 2, 3, 4, 5].map((issue) => ({ issue, score: 8 })),
    taskType: "fix",
    complexity: 2,
    expectedFiles: 2,
    expectedLines: 20,
    openQuestions: 0,
    riskyAreas: [],
  };
  const run = async (prompt: string) => {
    calls++;
    assert.ok(!prompt.includes('"minutes"'));
    return JSON.stringify(score);
  };
  const args = {
    issue: 100,
    text: "cache widget",
    timingPath: path,
    model: "cheap",
    run,
  };
  const first = await scoreSimilar(args);
  assert.deepEqual(first.score?.similar, score.similar);
  assert.deepEqual(first.score, score);
  assert.equal(first.basis, "agent and word overlap");
  await scoreSimilar(args);
  assert.equal(calls, 1);
  await scoreSimilar({ ...args, text: "cache widget changed" });
  await scoreSimilar({ ...args, rubricVersion: "next" });
  assert.equal(calls, 3);
  const stored = readFileSync(path, "utf8");
  assert.match(stored, /"model":"cheap"/);
  assert.match(stored, /"rubricVersion":/);
  const records = stored.split("\n").flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });
  assert.deepEqual(
    records.filter((line) => line.event === "scored")[0].score,
    score,
  );
});

test("an empty history still requests and saves a rubric", async () => {
  const { scoreSimilar } = await import("../../../src/domain/timing/score.ts");
  const path = history(0);
  let calls = 0;
  const score = {
    similar: [],
    taskType: "fix",
    complexity: 1,
    expectedFiles: 1,
    expectedLines: 2,
    openQuestions: 0,
    riskyAreas: [],
  };
  const args = {
    issue: 100,
    text: "new issue",
    timingPath: path,
    model: "cheap",
    run: async () => {
      calls++;
      return JSON.stringify(score);
    },
  };
  assert.deepEqual((await scoreSimilar(args)).score, score);
  assert.deepEqual((await scoreSimilar(args)).score, score);
  assert.equal(calls, 1);
});

test("a newly finished issue does not invalidate a cached score", async () => {
  const { scoreSimilar } = await import("../../../src/domain/timing/score.ts");
  const path = history(4);
  let calls = 0;
  const score = {
    similar: [1, 2, 3, 4].map((issue) => ({ issue, score: 8, minutes: 999 })),
    taskType: "fix",
    complexity: 2,
    expectedFiles: 1,
    expectedLines: 2,
    openQuestions: 0,
    riskyAreas: [],
    minutes: 999,
  };
  const args = {
    issue: 100,
    text: "cache widget",
    timingPath: path,
    model: "cheap",
    run: async () => {
      calls++;
      return JSON.stringify(score);
    },
  };
  const first = await scoreSimilar(args);
  appendFileSync(
    path,
    [
      { event: "picked", issue: 5, at: 0, issueText: "cache widget" },
      { event: "stage-start", issue: 5, at: 0 },
      { event: "stage-end", issue: 5, at: 60000 },
      { event: "landed", issue: 5, at: 60000 },
    ]
      .map((line) => JSON.stringify(line))
      .join("\n") + "\n",
  );
  const second = await scoreSimilar(args);
  assert.equal(calls, 1);
  assert.deepEqual(second.score, first.score);
  assert.ok(!JSON.stringify(second.score).includes("minutes"));
});

test("a malformed reply falls back to word overlap", async () => {
  const { scoreSimilar } = await import("../../../src/domain/timing/score.ts");
  const result = await scoreSimilar({
    issue: 100,
    text: "cache widget",
    timingPath: history(6),
    model: "cheap",
    run: async () => "not JSON",
  });
  assert.equal(result.basis, "word overlap only");
  assert.equal(result.score, undefined);
  assert.ok(result.estimate);
});

test("a stalled scorer is cancelled and falls back to word overlap", async (t) => {
  const { scoreSimilar } = await import("../../../src/domain/timing/score.ts");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let signal: AbortSignal | undefined;
  const path = history(6);
  const result = scoreSimilar({
    issue: 100,
    text: "cache widget",
    timingPath: path,
    model: "cheap",
    run: async (_, given) => {
      signal = given;
      return await new Promise<string>(() => {});
    },
  });
  t.mock.timers.tick(300_000);
  const got = await result;
  assert.equal(signal?.aborted, true);
  assert.equal(got.basis, "word overlap only");
  assert.ok(got.estimate);
  assert.doesNotMatch(readFileSync(path, "utf8"), /"event":"scored"/);
});

test("agent picks remain contributors after leaving the shortlist", () => {
  const got = similarIssues(
    "cache invalidation widget",
    finishedIssues(history(40)),
    undefined,
    [38, 39, 40],
  );
  assert.deepEqual(
    got.estimate!.basedOn.slice(-3).map((n) => n.issue),
    [38, 39, 40],
  );
});

test("a synchronously throwing scorer falls back without an unhandled rejection", async () => {
  const { scoreSimilar } = await import("../../../src/domain/timing/score.ts");
  const result = await scoreSimilar({
    issue: 100,
    text: "cache widget",
    timingPath: history(6),
    model: "cheap",
    run: () => {
      throw new Error("failed");
    },
  });
  assert.equal(result.basis, "word overlap only");
});

test("malformed replies are reused across models for unchanged issue text", async () => {
  const { scoreSimilar } = await import("../../../src/domain/timing/score.ts");
  const path = history(6);
  let calls = 0;
  const args = {
    issue: 100,
    text: "cache widget",
    timingPath: path,
    model: "first",
    run: async () => {
      calls++;
      return "invalid";
    },
  };
  await scoreSimilar(args);
  const result = await scoreSimilar({ ...args, model: "second" });
  assert.equal(calls, 1);
  assert.equal(result.basis, "word overlap only");
});

test("an interrupted score is retried and a fenced reply is read", async () => {
  const { scoreSimilar } = await import("../../../src/domain/timing/score.ts");
  const path = history(0);
  const controller = new AbortController();
  let calls = 0;
  const score = {
    similar: [],
    taskType: "fix",
    complexity: 1,
    expectedFiles: 1,
    expectedLines: 2,
    openQuestions: 0,
    riskyAreas: [],
  };
  const args = {
    issue: 100,
    text: "new issue",
    timingPath: path,
    model: "cheap",
    run: async () => {
      calls++;
      if (calls === 1) {
        controller.abort();
        throw new Error("stopped");
      }
      return `Here is the result:\n\`\`\`json\n${JSON.stringify(score)}\n\`\`\``;
    },
  };
  await scoreSimilar({ ...args, signal: controller.signal });
  assert.deepEqual((await scoreSimilar(args)).score, score);
  assert.equal(calls, 2);
});

test("unreadable history leaves scoring optional", async () => {
  const { scoreSimilar } = await import("../../../src/domain/timing/score.ts");
  const path = mkdtempSync(join(tmpdir(), "toddler-unreadable-"));
  const result = await scoreSimilar({
    issue: 1,
    text: "test",
    timingPath: path,
    model: "cheap",
    run: async () => "invalid",
  });
  assert.equal(result.basis, "word overlap only");
});

test("the scoring prompt includes historical specs, changed files and complexity examples without durations", async () => {
  const { scoreSimilar } = await import("../../../src/domain/timing/score.ts");
  const path = history(1);
  appendFileSync(
    path,
    "\n" +
      [
        {
          event: "picked",
          issue: 1,
          at: 0,
          issueText: "cache widget",
          specText: "Parent spec text",
        },
        { event: "landed", issue: 1, at: 0, changedFiles: ["src/cache.ts"] },
        { event: "scored", issue: 1, at: 0, score: { complexity: 3 } },
      ]
        .map((line) => JSON.stringify(line))
        .join("\n") +
      "\n",
  );
  let prompt = "";
  await scoreSimilar({
    issue: 100,
    text: "cache widget",
    timingPath: path,
    model: "cheap",
    run: async (input) => {
      prompt = input;
      return "invalid";
    },
  });
  assert.match(prompt, /Parent spec text/);
  assert.match(prompt, /src\/cache.ts/);
  assert.match(prompt, /"level":3/);
  assert.doesNotMatch(prompt, /"minutes"/);
});
