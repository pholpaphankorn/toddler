import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  adultLines,
  adultMinutes,
  estimateAdults,
} from "../../../src/domain/timing/adult-estimate.ts";

function fixture(closed: number) {
  const path = join(mkdtempSync(join(tmpdir(), "adult-")), "timing.jsonl");
  const lines = Array.from({ length: closed }, (_, i) =>
    JSON.stringify({
      v: 1,
      event: "closed",
      issue: i + 1,
      at: 1,
      activeMs: 600_000 * (i + 1),
    }),
  );
  // Other lines carry minutes too, and must not count.
  lines.push(
    JSON.stringify({
      v: 1,
      event: "stage-end",
      issue: 99,
      at: 1,
      activeMs: 9e9,
    }),
  );
  writeFileSync(path, lines.join("\n") + "\n");
  return adultMinutes(path);
}
const blockedBy = new Map([
  [20, [7]],
  [21, [7, 8]],
  [22, []],
]);

test("below the threshold an adult issue shows what it blocks and waits on a person", () => {
  const history = fixture(9);
  assert.equal(history.length, 9);
  const [seven, eight] = estimateAdults([7, 8], blockedBy, history);
  assert.deepEqual(seven, { issue: 7, blocks: [20, 21] });
  assert.deepEqual(adultLines([seven, eight]), [
    "  #7: waits on a person; blocks #20, #21",
    "  #8: waits on a person; blocks #21",
  ]);
});

test("at the threshold the estimate is person time from adult issues only", () => {
  const history = fixture(10);
  const [seven] = estimateAdults([7], blockedBy, history);
  // Median of 10..100 minutes.
  assert.equal(seven.minutes, 55);
  assert.match(
    adultLines([seven])[0],
    /about 55 min of person time; blocks #20, #21/,
  );
});
