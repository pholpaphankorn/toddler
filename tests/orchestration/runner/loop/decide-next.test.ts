// What a pass leads to: the order in which starting over, running work and a stale view come before the idle rules, which idle-decision.test.ts covers.
import test from "node:test";
import assert from "node:assert/strict";
import {
  decideNext,
  type PassFacts,
} from "../../../../src/orchestration/runner/loop/decide-next.ts";

// A run with nothing left to do: the idle rules alone would stop it.
const done: PassFacts = {
  startOver: false,
  busy: false,
  stale: false,
  interrupted: false,
  pastDeadline: false,
  lastStart: Infinity,
  heldByQuota: false,
  server: false,
  anyAvailable: true,
};
const rows: [string, Partial<PassFacts>, unknown][] = [
  ["starting over goes again", { startOver: true }, { do: "again" }],
  [
    "starting over comes before everything else",
    { startOver: true, busy: true, stale: true, interrupted: true },
    { do: "again" },
  ],
  ["running work is waited for", { busy: true }, { do: "work" }],
  [
    "running work comes before a stale view",
    { busy: true, stale: true },
    { do: "work" },
  ],
  [
    "running work is waited for after an interrupt and past the deadline",
    { busy: true, interrupted: true, pastDeadline: true },
    { do: "work" },
  ],
  ["a stale view is read again", { stale: true }, { do: "again" }],
  [
    "a stale view comes before the idle rules",
    { stale: true, interrupted: true, pastDeadline: true },
    { do: "again" },
  ],
  [
    "with none of these the idle rules decide",
    {},
    { do: "stop", stop: { kind: "no-available-issues" } },
  ],
];
for (const [name, facts, expected] of rows)
  test(`next: ${name}`, () => {
    assert.deepEqual(decideNext({ ...done, ...facts }), expected);
  });
