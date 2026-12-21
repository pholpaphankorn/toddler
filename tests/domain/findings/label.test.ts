import { test } from "node:test";
import assert from "node:assert/strict";
import { landingRepo } from "../../landing-repo.ts";
import {
  decidedSummary,
  decisionSection,
  labelFinding,
  type Finding,
} from "../../../src/domain/findings/index.ts";

const repo = landingRepo();
repo.commit("main", "README.md", "# T\nRun it with care.\n");
const base = repo.git("rev-parse", "HEAD");
// A later edit the base commit does not contain.
repo.commit("main", "GLOSSARY.md", "Added later.\n");
const read = (path: string) => {
  try {
    return repo.git("show", `${base}:${path}`);
  } catch {
    return undefined;
  }
};
const f = (over: Record<string, unknown> = {}) =>
  ({
    title: "t",
    steps: ["run it"],
    handsOn: false,
    adult: false,
    askBefore: "none",
    fingerprint: { role: "r", rule: "x", file: "src/a.ts", symbol: "s" },
    expected: { path: "README.md", quote: "Run it with care." },
    ...over,
  }) as unknown as Finding;
const missing = { expected: { path: "README.md", quote: "Never written." } };

test("a quote on the base commit makes a toddler issue", () => {
  assert.deepEqual(labelFinding(f(), read, []), {
    label: "toddler",
    by: "quote",
  });
});
test("a quote only in a later commit does not decide; toddler records a decision", () => {
  const later = { expected: { path: "GLOSSARY.md", quote: "Added later." } };
  assert.deepEqual(labelFinding(f(later), read, []), {
    label: "toddler",
    by: "decision",
  });
  assert.deepEqual(labelFinding(f(missing), read, []), {
    label: "toddler",
    by: "decision",
  });
});
test("an undecided finding in an askBefore class or on askPaths goes to ask", () => {
  assert.deepEqual(
    labelFinding(f({ ...missing, askBefore: "outside-repository" }), read, []),
    { label: "ask" },
  );
  assert.deepEqual(labelFinding(f(missing), read, ["src/**"]), {
    label: "ask",
  });
});
test("a quote still decides on an askPaths path", () => {
  assert.equal(labelFinding(f(), read, ["src/**"]).label, "toddler");
});
test("adult and person-only findings are adult whatever the quote says", () => {
  assert.equal(labelFinding(f({ adult: true }), read, []).label, "adult");
  assert.equal(labelFinding(f({ handsOn: true }), read, []).label, "adult");
});
test("steps that name a login file or test stay toddler", () => {
  const steps = [
    "Run node --test tests/claude-login.test.ts",
    "no device attached",
  ];
  assert.equal(labelFinding(f({ steps }), read, []).label, "toddler");
});
test("a quote from a file that is not a quotable source does not decide", () => {
  const code = { expected: { path: "src/a.ts", quote: "Run it with care." } };
  assert.deepEqual(labelFinding(f(code), read, []), {
    label: "toddler",
    by: "decision",
  });
});
test("decision section and summary", () => {
  assert.match(decisionSection(f()), /^## Decision toddler made/);
  assert.match(decidedSummary(["a", "b"]), /\(2\):\n- a\n- b/);
});
