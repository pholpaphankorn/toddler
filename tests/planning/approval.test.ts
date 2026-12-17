import assert from "node:assert/strict";
import { test } from "node:test";
import {
  proposal,
  substantiveChanges,
  verdict,
} from "../../src/planning/approval.ts";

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
