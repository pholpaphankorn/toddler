import assert from "node:assert/strict";
import { test } from "node:test";
import {
  intentQuestion,
  malformed,
  problems,
  safeRepair,
  checkPlan,
} from "../../../src/orchestration/planning/index.ts";
import { fixture, issue, type Seams, fillSlots } from "../../runner-fixture.ts";
import { findingBody } from "../../../src/adapters/tracker/forge-finding.ts";
import {
  followUpMarker,
  followUpText,
} from "../../../src/domain/findings/index.ts";

const config = { issueLabel: "toddler", adultLabel: "adult" };
const good =
  "## What to build\n\nA thing.\n\n## Acceptance criteria\n\n- [ ] It works";
const make = (over: Record<string, unknown> = {}) => ({
  number: 1,
  title: "T",
  body: good,
  labels: ["toddler"],
  ...over,
});

test("a well-formed issue has no problems; adult issues are skipped", () => {
  assert.deepEqual(problems(make(), config), []);
  assert.deepEqual(
    malformed([make({ body: "", labels: ["adult"] })], config),
    [],
  );
});

test("missing label, sections and checklist are reported", () => {
  const found = problems(
    make({ labels: [], body: "## Acceptance criteria\n\nnone" }),
    config,
  );
  assert.equal(found.length, 3);
});

test("a repair is safe only when it adds the issue label or keeps the body", () => {
  const bad = make({ labels: [], body: good });
  assert.deepEqual(
    safeRepair(bad, { issue: 1, addLabels: ["toddler"] }, config),
    { issue: 1, addLabels: ["toddler"] },
  );
  assert.equal(
    safeRepair(bad, { issue: 1, addLabels: ["toddler", "adult"] }, config),
    undefined,
  );
  const short = make({ body: "Do the thing\n\n- [ ] Done" });
  assert.ok(
    safeRepair(
      short,
      {
        issue: 1,
        body: "## What to build\n\nDo the thing\n\n- [ ] Done\n\n## Acceptance criteria\n",
      },
      config,
    ),
  );
  // Added criteria are invented intent.
  assert.equal(
    safeRepair(
      make({ body: "Make export faster" }),
      {
        issue: 1,
        body: "## What to build\n\nMake export faster\n\n## Acceptance criteria\n\n- [ ] Export finishes under 2s",
      },
      config,
    ),
    undefined,
  );
  // Rewriting the text, or inventing a body for an empty issue, guesses intent.
  assert.equal(
    safeRepair(
      short,
      {
        issue: 1,
        body: `## What to build\n\n${short.body}\n\n## Acceptance criteria\n\n## Must finish under 2s`,
      },
      config,
    ),
    undefined,
  );
  assert.equal(
    safeRepair(
      make({ body: `  ${short.body}  ` }),
      {
        issue: 1,
        body: `## What to build\n\n${short.body}\n\n## Acceptance criteria`,
      },
      config,
    ),
    undefined,
  );
  assert.equal(safeRepair(short, { issue: 1, body: good }, config), undefined);
  assert.equal(
    safeRepair(make({ body: "" }), { issue: 1, body: good }, config),
    undefined,
  );
});

test("plan repairs are read, bad ones dropped without rejecting the plan", () => {
  const entry = {
    issue: 1,
    priority: 1,
    dependencies: [],
    parallelSafe: false,
    reason: "r",
  };
  const plan = checkPlan(
    JSON.stringify({
      order: [entry],
      repairs: [{ issue: 1, addLabels: ["toddler"] }, { issue: 9 }, "x"],
    }),
    [1],
  );
  assert.deepEqual(plan?.repairs, [{ issue: 1, addLabels: ["toddler"] }]);
});

test("the question names the problems and is keyed per issue and problem set", () => {
  const a = intentQuestion({ issue: 4, problems: ["empty body"] });
  assert.match(a.finding.actual, /empty body/);
  assert.notEqual(
    a.key,
    intentQuestion({ issue: 4, problems: ["missing title"] }).key,
  );
});

const setup = (seams: Seams = {}) => {
  const { runner, tracker, events } = fixture({}, seams);
  const t = tracker as unknown as Record<string, unknown>;
  const filed: unknown[][] = [];
  const repairs: unknown[][] = [];
  t.issues = async () => [
    { ...issue(1, ["toddler"]), body: "Fix the behavior" },
    { ...issue(2, ["toddler"]), body: good },
  ];
  t.knownIssues = async () => [];
  t.writeFinding = async (...args: unknown[]) => {
    filed.push(args);
    return { number: 9, landed: "applied" };
  };
  t.writeRepair = async (number: number, repair: unknown) => {
    repairs.push([number, repair]);
    return "applied";
  };
  return { runner, t, tracker, filed, repairs, events };
};

test("missing intent is asked in an adult issue that blocks the malformed one", async () => {
  const { runner, filed, repairs } = setup();
  await runner.planning.planFirst();
  assert.equal(filed.length, 1);
  assert.equal(filed[0]?.[2], "adult");
  assert.deepEqual(repairs, [[1, { blockedBy: [9] }]]);
});

test("forge findings and decision follow-ups remain eligible for selection", async () => {
  const { runner, t, filed } = setup();
  t.issues = async () => [
    {
      ...issue(1),
      body: findingBody({
        title: "Bug",
        steps: ["Run"],
        expected: "Works",
        actual: "Fails",
        acceptance: ["Works"],
        fingerprint: { role: "testing", rule: "bug", file: "a", symbol: "b" },
      }),
    },
    {
      ...issue(2),
      body: `${followUpText("#3")}\n\n## Acceptance criteria\n\n- [ ] Done\n\n${followUpMarker(3)}`,
    },
  ];
  await runner.planning.planFirst();
  assert.equal(filed.length, 0);
  assert.deepEqual(
    (await runner.planning.candidates()).map((i) => i.number),
    [1, 2],
  );
});

test("closed clarification is asked again and blocks an issue still missing intent", async () => {
  const { runner, t, filed, repairs } = setup();
  const key = intentQuestion({
    issue: 1,
    problems: [
      "missing `## What to build` section",
      "missing `## Acceptance criteria` section",
    ],
  }).key;
  t.knownIssues = async () => [{ number: 8, key, state: "closed" }];
  await runner.planning.planFirst();
  assert.equal(filed.length, 1);
  assert.deepEqual(repairs, [[1, { blockedBy: [9] }]]);
});

test("a safe proposed repair is written instead of asking", async () => {
  const original = "Fix the behavior\n\n- [ ] Done";
  const body = `## What to build\n\nFix the behavior\n\n- [ ] Done\n\n## Acceptance criteria\n`;
  const planner = async () =>
    JSON.stringify({
      order: [
        {
          issue: 1,
          priority: 1,
          dependencies: [],
          parallelSafe: false,
          reason: "r",
        },
        {
          issue: 2,
          priority: 2,
          dependencies: [],
          parallelSafe: false,
          reason: "r",
        },
      ],
      repairs: [{ issue: 1, body }],
    });
  const { runner, t, filed, repairs } = setup({ planner: planner as never });
  t.issues = async () => [
    { ...issue(1, ["toddler"]), body: original },
    { ...issue(2, ["toddler"]), body: good },
  ];
  await runner.planning.planFirst();
  assert.equal(filed.length, 0);
  assert.deepEqual(repairs, [[1, { body }]]);
});

test("an issue whose only problem is a missing label is reported, not asked about", async () => {
  const { runner, t, filed, repairs } = setup();
  t.issues = async () => [];
  t.drafts = async () => [{ ...issue(3, []), body: good }];
  await runner.planning.planFirst();
  assert.equal(filed.length, 0);
  assert.deepEqual(repairs, []);
});

test("a malformed draft is only reported; a malformed queued issue is held from selection", async () => {
  const { runner, t, filed, repairs } = setup();
  t.drafts = async () => [{ ...issue(3, []), body: "vague" }];
  await runner.planning.planFirst();
  assert.equal(filed.length, 1);
  assert.deepEqual(repairs, [[1, { blockedBy: [9] }]]);
  assert.deepEqual(
    (await runner.planning.candidates()).map((i) => i.number),
    [2],
  );
});

test("a tracker failure during a fill is reported without stopping selection", async (test) => {
  const { runner, t, tracker } = setup();
  t.issues = async () => [{ ...issue(1), body: "vague" }];
  t.writeFinding = async () => {
    throw new Error("tracker unavailable");
  };
  const errors: string[] = [];
  test.mock.method(console, "error", (message: string) => errors.push(message));
  await fillSlots(runner, "main", () => {});
  assert.ok(
    errors.some((message) => message.includes("[format] tracker unavailable")),
  );
  assert.deepEqual(await runner.planning.candidates(), []);
});

test("unchanged malformed drafts are reported once across planning and fill passes", async (test) => {
  const { runner, t } = setup();
  t.issues = async () => [];
  t.drafts = async () => [{ ...issue(3, []), body: "vague" }];
  const errors: string[] = [];
  test.mock.method(console, "error", (message: string) => errors.push(message));
  await runner.planning.planFirst();
  await fillSlots(runner, "main", () => {});
  await fillSlots(runner, "main", () => {});
  assert.equal(
    errors.filter((message) => message.includes("issue #3 is malformed"))
      .length,
    1,
  );
});

// A tracker that writes repairs itself commits each one on the base; the host delivers that branch and discards it.
test("a repair the tracker writes on the base is delivered as its own change, then its branch is discarded", async () => {
  const { runner, t, repairs, events } = setup();
  const written: unknown[][] = [];
  const discarded: string[] = [];
  t.writeRepair = async (...args: unknown[]) => {
    written.push(args);
    return { branch: "repair-1", sha: "sha-1" };
  };
  t.discardFinding = async (branch: string) => void discarded.push(branch);
  await runner.planning.planFirst();
  assert.equal(written.length, 1);
  assert.equal(written[0]?.[0], 1);
  assert.deepEqual(written[0]?.[1], { blockedBy: [9] });
  assert.deepEqual(repairs, []);
  const opened = events.filter((e) => e[0] === "open");
  assert.equal(opened.length, 1);
  assert.deepEqual(opened[0]?.slice(0, 5), [
    "open",
    "repair-1",
    "sha-1",
    "HEAD",
    "Repair format of issue 1",
  ]);
  assert.match(String(opened[0]?.[5]), /format of issue 1/);
  assert.deepEqual(discarded, ["repair-1"]);
});
