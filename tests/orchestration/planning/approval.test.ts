import assert from "node:assert/strict";
import { test } from "node:test";
import {
  planChanges,
  proposal,
  substantiveChanges,
  verdict,
} from "../../../src/orchestration/planning/approval.ts";

const entry = (
  issue: number,
  priority: number,
  dependencies: number[] = [],
) => ({
  issue,
  priority,
  dependencies,
  parallelSafe: false,
  reason: "r",
});
const current = [
  { issue: 1, priority: 1, dependencies: [] },
  { issue: 2, priority: 2, dependencies: [] },
];

test("only priority and dependency changes are substantive", () => {
  assert.deepEqual(
    substantiveChanges(current, { order: [entry(1, 1), entry(2, 2)] }),
    [],
  );
  assert.deepEqual(
    substantiveChanges(current, { order: [entry(1, 2, [2]), entry(2, 1)] }),
    ["#1: priority 1 -> 2", "#1: depends on none -> #2", "#2: priority 2 -> 1"],
  );
});

test("newly granted parallel-safety is substantive and shows its basis", () => {
  const plan = {
    order: [
      { ...entry(1, 1), parallelSafe: true, parallelBasis: "no shared state" },
      entry(2, 2),
    ],
  };
  assert.deepEqual(substantiveChanges(current, plan), [
    "#1: run in parallel with other work (basis: no shared state)",
  ]);
  assert.deepEqual(
    substantiveChanges(
      [{ ...current[0]!, parallelSafe: true }, current[1]!],
      plan,
    ),
    [],
  );
});

test("one proposal separates substantive changes from format-only repairs", () => {
  const { finding } = proposal(["#1: priority 1 -> 2"], ["fixed a label"]);
  assert.match(
    finding.actual,
    /Substantive[^]*#1: priority 1 -> 2[^]*Format-only[^]*fixed a label/,
  );
});

test("accepted only when closed as completed; rejection and silence keep the queue", () => {
  const { key } = proposal(["x"]);
  const known = (state: "open" | "closed", wontfix?: boolean) => [
    { number: 9, title: "t", state, key, wontfix },
  ];
  assert.equal(verdict([], key), "unasked");
  assert.equal(verdict(known("open"), key), "pending");
  assert.equal(verdict(known("closed", true), key), "rejected");
  assert.equal(verdict(known("closed"), key), "accepted");
});

test("a plan back to number order rewrites priorities a former plan reversed", () => {
  const stored = [
    { issue: 1, priority: 2, dependencies: [] },
    { issue: 2, priority: 1, dependencies: [] },
  ];
  assert.deepEqual(planChanges(stored, { order: [entry(1, 1), entry(2, 2)] }), [
    { issue: 1, priority: 1 },
    { issue: 2, priority: 2 },
  ]);
});
