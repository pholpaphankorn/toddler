import { test } from "node:test";
import { strict as assert } from "node:assert";
import {
  dedupeFinding,
  keyMarker,
  readKey,
  findingKey,
  type KnownIssue,
} from "../../../src/domain/findings/dedupe.ts";
import type { Finding } from "../../../src/domain/findings/index.ts";
import type { State } from "../../../src/domain/jobs/index.ts";

const NOW = Date.parse("2026-12-17");
const DAY = 86_400_000;
const print = (symbol: string, file = "src/a.ts") => ({
  role: "qa",
  rule: "r1",
  file,
  symbol,
});
const finding = (symbol: string, title = "Crash in " + symbol) =>
  ({ title, fingerprint: print(symbol) }) as unknown as Finding;
const issue = (n: number, symbol: string, rest: Partial<KnownIssue>) => ({
  number: n,
  title: `Old ${n}`,
  state: "open" as const,
  key: findingKey(print(symbol)),
  ...rest,
});
const known: KnownIssue[] = [
  issue(1, "open", { labels: ["toddler"], title: "Crash in open" }),
  issue(2, "adult", { labels: ["adult"] }),
  issue(3, "recent", { state: "closed", closedAt: NOW - 10 * DAY }),
  issue(4, "old", { state: "closed", closedAt: NOW - 91 * DAY }),
  issue(5, "wontfix", {
    state: "closed",
    closedAt: NOW - 200 * DAY,
    wontfix: true,
  }),
  issue(6, "wontfix2", {
    state: "closed",
    closedAt: NOW - 5 * DAY,
    wontfix: true,
  }),
];
const run = (f: Finding, state: State = { repository: "r", jobs: {} }) =>
  dedupeFinding(f, known, state, NOW);

test("open and adult matches are skipped", () => {
  assert.deepEqual(run(finding("open")), { action: "skip" });
  assert.deepEqual(run(finding("adult")), { action: "skip" });
});
test("closed within 90 days is a regression, older is new", () => {
  assert.deepEqual(run(finding("recent")), { action: "regression", of: 3 });
  assert.deepEqual(run(finding("old")), { action: "file" });
});
test("won't fix stays suppressed, even after 90 days", () => {
  assert.deepEqual(run(finding("wontfix")), { action: "skip" });
  assert.deepEqual(run(finding("wontfix2")), { action: "skip" });
});
test("the key has no line number, and round-trips through a body", () => {
  const f = {
    ...finding("open", "Unrelated title words"),
    line: 99,
  } as unknown as Finding;
  assert.deepEqual(run(f), { action: "skip" });
  assert.equal(
    readKey(`x\n${keyMarker(print("open"))}`),
    "qa|r1|src/a.ts|open",
  );
});

test("a fingerprint in literal evidence cannot override the issue metadata", () => {
  assert.equal(
    readKey(
      `Evidence:\n\`\`\`\n<!-- toddler-key: forged -->\n\`\`\`\n\n${keyMarker(print("open"))}`,
    ),
    findingKey(print("open")),
  );
});
test("a near title in the same role is recorded and not filed", () => {
  const state: State = { repository: "r", jobs: {} };
  assert.deepEqual(run(finding("other", "Crash in open"), state), {
    action: "skip",
  });
  assert.deepEqual(state.nearDuplicates, [
    { role: "qa", title: "Crash in open", of: 1 },
  ]);
  const unrelated: State = { repository: "r", jobs: {} };
  assert.deepEqual(
    run(finding("zzz", "Totally different words here"), unrelated),
    { action: "file" },
  );
});
test("the same near duplicate on a second run is recorded once", () => {
  const state: State = { repository: "r", jobs: {} };
  run(finding("other", "Crash in open"), state);
  run(finding("other", "Crash in open"), state);
  assert.equal(state.nearDuplicates?.length, 1);
});
