// Owns Claude usage parsing tests; leaves login and adapter coverage to sibling tests.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import type { StreamLimit } from "../../../../src/adapters/providers/shared.ts";
import {
  claudeStreamLimit,
  claudeStreamReading,
  claudeUsage,
} from "../../../../src/adapters/providers/claude/usage.ts";

// Scale: Claude Code 2.1.336 documents the event itself (in its bundled schema text): `utilization` is "the fraction of
// the window used (usually 0-1 ... values above 1 occur when usage runs past a window cap)" and `resetsAt` is unix epoch
// seconds, so claudeStreamLimit multiplies by 100 and caps at 100. The fixtures follow that shape. A live capture was
// not possible here (the sandbox has no Claude login: `claude -p` answers "Not logged in"), so they are not recordings.
const fixture = (name: string) =>
  readFileSync(
    fileURLToPath(new URL(`../../../fixtures/stream/${name}`, import.meta.url)),
    "utf8",
  ).split("\n");
const limitsOf = (lines: string[]) => {
  const latest = new Map<string, StreamLimit>();
  for (const line of lines) {
    const limit = claudeStreamLimit(line);
    if (limit) latest.set(limit.type, limit);
  }
  return [...latest.values()];
};
test("fixture stream yields utilization, reset time and limit type; bad lines are ignored", () => {
  assert.deepEqual(limitsOf(fixture("claude-rate-limit-events.jsonl")), [
    { type: "five_hour", utilization: 50, resetsAt: 1893456000 },
    { type: "seven_day", utilization: 80, resetsAt: 1893801600 },
  ]);
  assert.deepEqual(limitsOf(fixture("claude-no-rate-limit-event.jsonl")), []);
});

test("a stream reading equals the endpoint reading for the same usage", () => {
  const at = Date.now();
  const fromStream = claudeStreamReading(
    [{ type: "five_hour", utilization: 95, resetsAt: 1893456000 }],
    at,
  );
  const fromEndpoint = claudeUsage(
    {
      limits: [
        {
          kind: "session",
          percent: 95,
          resets_at: new Date(1893456000_000).toISOString(),
        },
        { kind: "weekly_all", percent: 10 },
      ],
    },
    at,
  );
  assert.deepEqual(fromStream.fiveHour, fromEndpoint.fiveHour);
});
