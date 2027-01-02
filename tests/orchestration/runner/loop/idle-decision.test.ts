// What an idle run does next, one row for each rule of the decision.
import test from "node:test";
import assert from "node:assert/strict";
import {
  idleDecision,
  type IdleDecision,
  type IdleFacts,
} from "../../../../src/orchestration/runner/loop/decide-next.ts";

const MIN = 60_000;

// The rows were written from the run-level stop tests: each names the run-level case it stands for.
const idle: IdleFacts = {
  interrupted: false,
  pastDeadline: false,
  lastStart: Infinity,
  heldByQuota: false,
  server: false,
  anyAvailable: true,
};
const quotaSleep = {
  at: 17 * MIN,
  detail: "sleeping until 03:17 (codex: reset 03:16; claude: reset 03:16)",
};
const held = { heldByQuota: true, anyAvailable: false, quotaSleep };
const stop = (kind: string) => ({ do: "stop", stop: { kind } });
const rows: [string, Partial<IdleFacts>, unknown][] = [
  ["an interrupt ends the run", { interrupted: true }, stop("interrupted")],
  [
    "an interrupt comes before the deadline and a quota hold",
    { interrupted: true, pastDeadline: true, ...held },
    stop("interrupted"),
  ],
  [
    "past the deadline with nothing held: the deadline",
    { pastDeadline: true },
    stop("deadline"),
  ],
  [
    "past the deadline with an issue held: waiting on quota",
    { pastDeadline: true, ...held },
    stop("waiting-on-quota"),
  ],
  [
    "a forge retry is owed: wait for it quietly",
    { retryAt: 2 * MIN },
    { do: "wait", until: 2 * MIN },
  ],
  [
    "a forge retry is owed in server mode with nothing held: wait for it",
    { retryAt: 2 * MIN, server: true },
    { do: "wait", until: 2 * MIN },
  ],
  [
    "a forge retry before the quota wake: wait for the retry",
    { retryAt: 2 * MIN, ...held },
    { do: "wait", until: 2 * MIN },
  ],
  [
    "a quota wake before the forge retry: wait for the wake",
    { retryAt: 30 * MIN, ...held },
    { do: "wait", until: 17 * MIN },
  ],
  [
    "a forge retry and a quota hold in server mode: waiting on quota",
    { retryAt: 2 * MIN, server: true, ...held },
    stop("waiting-on-quota"),
  ],
  [
    "a forge retry due after the last stage start with an issue held: waiting on quota",
    { retryAt: 2 * MIN, lastStart: MIN, ...held },
    stop("waiting-on-quota"),
  ],
  [
    "a forge retry due after the last stage start with nothing held: the deadline",
    { retryAt: 2 * MIN, lastStart: MIN },
    stop("deadline"),
  ],
  [
    "a forge retry due exactly at the last stage start: wait for it",
    { retryAt: 2 * MIN, lastStart: 2 * MIN },
    { do: "wait", until: 2 * MIN },
  ],
  [
    "nothing held and a provider has quota: no available issues",
    {},
    stop("no-available-issues"),
  ],
  [
    "no provider has quota and no wake is known, on a host: no provider quota",
    { heldByQuota: true, anyAvailable: false },
    stop("no-provider-quota"),
  ],
  [
    "no provider has quota and no wake is known, in server mode: waiting on quota",
    { heldByQuota: true, anyAvailable: false, server: true },
    stop("waiting-on-quota"),
  ],
  [
    "a quota wake in server mode: say when it would wake and end waiting on quota",
    { server: true, ...held },
    {
      ...stop("waiting-on-quota"),
      say: "[run] not sleeping (server mode); would wake until 03:17 (codex: reset 03:16; claude: reset 03:16)",
    },
  ],
  [
    "a quota wake after the last stage start: waiting on quota",
    { lastStart: 10 * MIN, ...held },
    stop("waiting-on-quota"),
  ],
  [
    "a quota wake exactly at the last stage start: sleep",
    { lastStart: 17 * MIN, ...held },
    { do: "sleep", until: 17 * MIN, detail: quotaSleep.detail },
  ],
  [
    "a quota wake with no deadline: sleep until it",
    held,
    { do: "sleep", until: 17 * MIN, detail: quotaSleep.detail },
  ],
];
for (const [name, facts, expected] of rows)
  test(`idle decision: ${name}`, () => {
    const decision: IdleDecision = idleDecision({ ...idle, ...facts });
    assert.deepEqual(decision, expected);
  });
