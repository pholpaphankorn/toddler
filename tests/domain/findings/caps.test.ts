import { test } from "node:test";
import { writeFindingFile } from "../../tracker-base.ts";
import assert from "node:assert/strict";
import { landingRepo } from "../../landing-repo.ts";
import { command } from "../../../src/infrastructure/utils/index.ts";
import { FilesTracker } from "../../../src/adapters/tracker/index.ts";
import { defaults } from "../../../src/domain/config/index.ts";
import {
  applyCaps,
  findingKey,
  type Candidate,
  type KnownIssue,
  type Label,
  type Limits,
} from "../../../src/domain/findings/index.ts";
import type { Finding } from "../../../src/domain/findings/index.ts";
import type { State } from "../../../src/domain/jobs/index.ts";

const limits: Limits = {
  issueCap: defaults.issueCap,
  openIssueLimit: defaults.openIssueLimit,
  adultIssueCap: defaults.adultIssueCap,
  adultOpenLimit: defaults.adultOpenLimit,
};
// Local noon, so no window edge falls inside the test day.
const day1 = new Date(2026, 11, 17, 12).getTime();
const day2 = new Date(2026, 11, 18, 12).getTime();
const state = (): State => ({ repository: "r", jobs: {} });
const cand = (
  n: number,
  role = "testing",
  labels: Label[] = ["toddler"],
): Candidate => ({
  labels,
  finding: {
    title: `Finding ${role} ${n}`,
    fingerprint: { role, rule: "r", file: "a.ts", symbol: `s${n}` },
  } as unknown as Finding,
});
const many = (n: number, role = "testing", labels?: Label[]) =>
  Array.from({ length: n }, (_, i) => cand(i + 1, role, labels));
const titles = (list: Candidate[]) => list.map((c) => c.finding.title);
const open = (role: string, n: number, label = "toddler"): KnownIssue[] =>
  Array.from({ length: n }, (_, i) => ({
    number: i + 1,
    title: `Open ${i}`,
    state: "open",
    labels: [label],
    key: findingKey({ role, rule: "r", file: "f", symbol: `o${i}` }),
  }));

test("a finding found again while held, or opened meanwhile, is written once", () => {
  const one = { ...limits, issueCap: { count: 1, per: "day" as const } };
  const [a, b] = many(2);
  const s = state();
  applyCaps(s, [a, b], [], one, day1, "r1");
  assert.equal(s.heldFindings!.length, 1);
  // Re-found on a later run: not queued twice.
  const next = applyCaps(s, [cand(2)], [], one, day2, "r2");
  assert.deepEqual(titles(next), [b.finding.title]);
  assert.equal(s.heldFindings!.length, 0);
  // Becomes an open issue while held: dropped.
  const t = state();
  applyCaps(t, [a, b], [], one, day1, "r1");
  const known: KnownIssue[] = [
    {
      number: 9,
      title: "b",
      state: "open",
      labels: ["toddler"],
      key: findingKey(b.finding.fingerprint),
    },
  ];
  assert.equal(applyCaps(t, [], known, one, day2, "r2").length, 0);
});

test("the eleventh finding in one local day is held, and written first the next day", async () => {
  const s = state();
  const all = many(12);
  const first = applyCaps(s, all.slice(0, 11), [], limits, day1, "run1");
  assert.equal(first.length, 10);
  assert.deepEqual(titles(s.heldFindings!), [all[10].finding.title]);
  // Newer findings queue behind the held one.
  const next = applyCaps(s, [all[11]], [], limits, day2, "run1");
  assert.deepEqual(titles(next), [
    all[10].finding.title,
    all[11].finding.title,
  ]);
  assert.deepEqual(s.heldFindings, []);
});

test("written issues are read back: ten of eleven reach the tracker on day one, the held one on day two", async () => {
  const repo = landingRepo();
  const tracker = new FilesTracker(repo.root, command);
  const s = state();
  const written: string[] = [];
  const write = async (list: Candidate[]) => {
    for (const c of list) {
      const w = await writeFindingFile(
        tracker,
        {
          title: c.finding.title,
          steps: ["a"],
          expected: "e",
          actual: "a",
          acceptance: ["x"],
        },
        "testing",
        "toddler",
        "main",
      );
      written.push(repo.git("show", `${w.sha}:${w.file}`));
    }
  };
  await write(applyCaps(s, many(11), [], limits, day1, "r"));
  assert.equal(written.length, 10);
  assert.ok(!written.some((t) => t.includes("Finding testing 11")));
  await write(applyCaps(s, [], [], limits, day2, "r"));
  assert.equal(written.length, 11);
  assert.match(written[10], /Finding testing 11/);
});

test("the third adult issue in a day is held; three open adult issues write none; toddler issues still go", () => {
  const s = state();
  const out = applyCaps(
    s,
    many(3, "testing", ["adult"]),
    [],
    limits,
    day1,
    "r",
  );
  assert.equal(out.length, 2);
  assert.equal(s.heldFindings!.length, 1);
  const t = state();
  const known = open("testing", 3, "adult");
  assert.equal(
    applyCaps(t, many(1, "testing", ["adult"]), known, limits, day1, "r")
      .length,
    0,
  );
  const toddler = applyCaps(t, [cand(9)], known, limits, day1, "r");
  assert.deepEqual(titles(toddler), ["Finding testing 9"]);
});

test("a decision issue and its follow-up are held together and the follow-up uses the toddler cap", () => {
  const s = state();
  applyCaps(s, many(10), [], limits, day1, "r");
  const out = applyCaps(
    s,
    [cand(50, "testing", ["adult", "toddler"])],
    [],
    limits,
    day1,
    "r",
  );
  assert.equal(out.length, 0);
  assert.equal(s.heldFindings!.length, 1);
  const next = applyCaps(s, [], [], limits, day2, "r");
  assert.equal(next.length, 1);
});

test("a rolling hour and a run window", () => {
  const hour = { ...limits, issueCap: { count: 2, per: "hour" as const } };
  const s = state();
  assert.equal(applyCaps(s, many(3), [], hour, day1, "r").length, 2);
  assert.equal(applyCaps(s, [], [], hour, day1 + 59 * 60_000, "r").length, 0);
  assert.equal(applyCaps(s, [], [], hour, day1 + 61 * 60_000, "r").length, 1);
  const run = { ...limits, issueCap: { count: 2, per: "run" as const } };
  const t = state();
  assert.equal(applyCaps(t, many(3), [], run, day1, "r1").length, 2);
  assert.equal(applyCaps(t, [], [], run, day2, "r1").length, 0);
  assert.equal(applyCaps(t, [], [], run, day2, "r2").length, 1);
});

test("a role at openIssueLimit writes nothing, and its findings wait", () => {
  const s = state();
  const known = open("testing", 10);
  assert.equal(applyCaps(s, many(2), known, limits, day1, "r").length, 0);
  assert.equal(s.heldFindings!.length, 2);
  assert.equal(
    applyCaps(s, [], open("testing", 9), limits, day1, "r").length,
    1,
  );
});

test("a second role is not held by the first role's cap", () => {
  const s = state();
  applyCaps(s, many(10), [], limits, day1, "r");
  const out = applyCaps(
    s,
    [...many(1), cand(1, "security")],
    [],
    limits,
    day1,
    "r",
  );
  assert.deepEqual(titles(out), ["Finding security 1"]);
});

test("a decision held by the adult limit does not hold newer toddler findings", () => {
  const s = state();
  const out = applyCaps(
    s,
    [cand(1, "testing", ["adult", "toddler"]), cand(2)],
    open("testing", 3, "adult"),
    limits,
    day1,
    "r",
  );
  assert.deepEqual(titles(out), [cand(2).finding.title]);
  assert.equal(s.heldFindings!.length, 1);
});

test("a dependent of a held blocker is held with it, not admitted", () => {
  const blocker = cand(1, "refactoring", ["adult"]);
  const dependent = cand(2, "refactoring");
  (dependent.finding as { blockedBy?: string[] }).blockedBy = [
    blocker.finding.title,
  ];
  const none = { ...limits, adultIssueCap: { count: 0, per: "day" as const } };
  const s = state();
  const out = applyCaps(s, [blocker, dependent], [], none, day1, "r");
  assert.deepEqual(titles(out), []);
  assert.deepEqual(titles(s.heldFindings!), titles([blocker, dependent]));
  assert.equal(s.filedFindings!.length, 0);
});

test("a changed count or window applies on the next call", () => {
  const s = state();
  applyCaps(
    s,
    many(3),
    [],
    { ...limits, issueCap: { count: 1, per: "day" } },
    day1,
    "r",
  );
  assert.equal(s.heldFindings!.length, 2);
  const out = applyCaps(
    s,
    [],
    [],
    { ...limits, issueCap: { count: 3, per: "day" } },
    day1,
    "r",
  );
  assert.equal(out.length, 2);
});
