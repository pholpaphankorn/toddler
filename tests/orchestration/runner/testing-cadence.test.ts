import test, { afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { fixture, fillSlots } from "../../runner-fixture.ts";

const REPRODUCE =
  "a test reproduces this and fails on the base branch, then passes";
const finding = (title: string, extra: object = {}) => ({
  title,
  kind: "bug",
  severity: "low",
  fingerprint: { role: "testing", rule: "r", file: "a.ts", symbol: title },
  steps: ["run it"],
  expected: { path: "a.ts", quote: "ok" },
  actual: "not ok",
  environment: { commit: "c", node: "n", git: "g", macos: "m" },
  evidence: "output",
  acceptance: [REPRODUCE],
  handsOn: false,
  adult: false,
  askBefore: "none",
  ...extra,
});
const answer = (...findings: object[]) =>
  `Charter: docs walkthrough\n<sandcastle-findings>${JSON.stringify({ findings })}</sandcastle-findings>`;

const NIGHT = new Date(2026, 11, 17, 2, 0).getTime();
const DAY = 24 * 3_600_000;

// A fake night: the clock is fixed and moved by hand; each session and each issue written is read back.
function night(reply: () => string = () => answer()) {
  const made = fixture({ loops: ["testing"] });
  const { runner, tracker, fakeStage } = made;
  let now = NIGHT;
  mock.method(Date, "now", () => now);
  const sessions: { role: string; model?: string }[] = [];
  const written: { title: string; role: string; label: string }[] = [];
  let running = 0;
  let overlap = 0;
  fakeStage.run = async (request) => {
    sessions.push({ role: request.role, model: request.model });
    overlap = Math.max(overlap, ++running);
    await new Promise((resolve) => setImmediate(resolve));
    running--;
    return { log: "", sha: "base", stdout: reply(), verification: "" };
  };
  tracker.writeFinding = async (item, role, label) => {
    written.push({ title: item.title, role, label });
    return { number: written.length, landed: "applied" };
  };
  const fill = async () => {
    const tracked: Promise<void>[] = [];
    await fillSlots(runner, "main", (p) => void tracked.push(p));
    await Promise.all(tracked);
  };
  return {
    ...made,
    sessions,
    written,
    fill,
    overlap: () => overlap,
    at: (time: number) => (now = time),
  };
}

test("one baseline session runs each night, and the next night another", async () => {
  const n = night();
  await n.fill();
  await n.fill();
  assert.equal(n.sessions.length, 1);
  n.at(NIGHT + 3_600_000);
  await n.fill();
  assert.equal(n.sessions.length, 1, "the same night");
  n.at(NIGHT + DAY);
  await n.fill();
  assert.equal(n.sessions.length, 2);
});

test("the last issue of a spec landing starts a session, an unfinished spec does not", async () => {
  const n = night();
  await n.fill();
  assert.equal(n.sessions.length, 1);
  const { runner, tracker } = n;
  const job = (number: number) =>
    ({
      number,
      branch: `b${number}`,
      baseBranch: "main",
      baseSha: "base",
      spec: 1,
      status: "landed",
      reviewRounds: 0,
      mergeFixRounds: 0,
    }) as never;
  runner.store.state.jobs[5] = job(5);
  tracker.lineage = async () => ({ spec: 1, blockers: [] });
  tracker.issues = async () => [
    { number: 6, title: "next", labels: ["blocked"] },
  ];
  await n.fill();
  assert.equal(n.sessions.length, 1, "issue 6 of spec 1 is still open");
  tracker.issues = async () => [];
  await n.fill();
  assert.equal(n.sessions.length, 2);
  await n.fill();
  assert.equal(n.sessions.length, 2, "the landing is looked at once");
});

test("two testing sessions never run at once", async () => {
  const n = night();
  await Promise.all([n.fill(), n.fill()]);
  assert.equal(n.sessions.length, 1);
  assert.equal(n.overlap(), 1);
});

test("the testing session uses the review role's models", async () => {
  const n = night();
  await n.fill();
  assert.deepEqual(n.sessions, [
    {
      role: "review",
      model: n.runner.project.config.roles.review.models.codex,
    },
  ]);
});

test("a session's findings are written as issues, an askBefore one as an adult decision", async () => {
  const n = night(() =>
    answer(
      finding("Plain"),
      finding("Risky", {
        askBefore: "outside-repository",
        decision: {
          question: "Publish?",
          options: ["yes", "no"],
          recommendation: "no",
        },
      }),
    ),
  );
  await n.fill();
  assert.deepEqual(n.written, [
    { title: "Plain", role: "testing", label: "toddler" },
    { title: "Risky", role: "testing", label: "adult" },
  ]);
  await n.fill();
  assert.equal(n.written.length, 2, "nothing is written twice");
});

afterEach(() => mock.restoreAll());
