import { report } from "../../runner-fixture.ts";

import test from "node:test";
import assert from "node:assert/strict";

import { reviewReport } from "../../../src/domain/review/verdict.ts";

import "../../../src/adapters/providers/index.ts";

test("review approval requires exactly one valid verdict without findings", () => {
  assert.equal(reviewReport(report()).verdict, "approved");
  assert.throws(() => reviewReport("looks good"));
  assert.throws(() => reviewReport(report() + report()));
  assert.equal(
    reviewReport("carries the `<sandcastle-review>` format\n" + report())
      .verdict,
    "approved",
  );
  const spaced = (text: string) =>
    text.replace("<sandcastle-review>", "<sandcastle-review>\n  ");
  assert.equal(reviewReport(spaced(report())).verdict, "approved");
  assert.throws(() =>
    reviewReport(spaced(report("changes_requested")) + report()),
  );
  assert.throws(() =>
    reviewReport(
      '<sandcastle-review>{"verdict":"approved","findings":["broken"]}</sandcastle-review>',
    ),
  );
});
