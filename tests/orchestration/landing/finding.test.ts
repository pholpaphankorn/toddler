import { test } from "node:test";
import { baseAt, writeFindingFile } from "../../tracker-base.ts";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { landingRepo } from "../../landing-repo.ts";
import { command } from "../../../src/infrastructure/utils/index.ts";
import { FilesTracker } from "../../../src/adapters/tracker/index.ts";
import { NoneForge } from "../../../src/adapters/forge/none.ts";
import { readKey, findingKey } from "../../../src/domain/findings/dedupe.ts";
import {
  landFinding,
  landPlan,
} from "../../../src/orchestration/landing/finding.ts";
import type { Delivery } from "../../../src/adapters/forge/index.ts";
import type { Forge } from "../../../src/adapters/forge/index.ts";

const finding = (title = "Doctor crashes") => ({
  title,
  steps: ["run doctor", "read output"],
  expected: "no crash",
  actual: "crash",
  acceptance: ["doctor exits 0"],
});

function fixture() {
  const repo = landingRepo();
  mkdirSync(join(repo.root, ".sandcastle/specs/3-other/issues"), {
    recursive: true,
  });
  writeFileSync(
    join(repo.root, ".sandcastle/specs/3-other/issues/41-x.md"),
    "---\ntitle: X\n---\n",
  );
  repo.git("add", ".");
  repo.git("commit", "-qm", "specs");
  return { repo, tracker: new FilesTracker(repo.root, command) };
}

test("a finding becomes one issue file numbered above every spec, read back with its labels", async () => {
  const { repo, tracker } = fixture();
  const a = await writeFindingFile(
    tracker,
    finding(),
    "testing",
    "toddler",
    "main",
  );
  const b = await writeFindingFile(
    tracker,
    finding("Other"),
    "testing",
    "adult",
    "main",
  );
  assert.equal(a.number, 42);
  assert.equal(b.number, 43);
  const text = repo.git("show", `${a.sha}:${a.file}`);
  assert.match(text, /## Acceptance criteria\n\n- \[ \] doctor exits 0/);
  assert.match(text, /1\. run doctor/);
  assert.match(text, /### Expected\n\nno crash/);
  assert.match(text, /### Actual\n\ncrash/);
  // The same spec holds both, and only the two labels are written.
  assert.equal(a.file.split("/")[2], b.file.split("/")[2]);
  repo.git("checkout", "-q", a.branch);
  const read = await new FilesTracker(repo.root, command).issues();
  const issue = read.find((i) => i.number === 42)!;
  assert.equal(issue.title, "Doctor crashes");
  assert.deepEqual(issue.labels, ["toddler", "found-by-testing"]);
  // The host's own commit: configured identity, one parent (main), touching only the findings spec.
  assert.equal(
    repo.git("log", "-1", "--format=%an <%ae>", a.sha),
    "t <t@example.com>",
  );
  assert.equal(
    repo.git("rev-parse", `${a.sha}^`),
    repo.git("rev-parse", "main"),
  );
  assert.deepEqual(
    repo.git("diff", "--name-only", `${a.sha}^`, a.sha).split("\n"),
    [
      ".sandcastle/specs/4-testing-findings/issues/42-doctor-crashes.md",
      ".sandcastle/specs/4-testing-findings/spec.md",
    ],
  );
});

test("a label never repeats under concurrent writes and a title with YAML text reads back", async () => {
  const { repo, tracker } = fixture();
  const titles = ["a: b # c", "[x] y", "!!!"];
  const written = await Promise.all(
    titles.map((t) =>
      writeFindingFile(tracker, finding(t), "testing", "toddler", "main"),
    ),
  );
  assert.equal(new Set(written.map((w) => w.number)).size, 3);
  assert.match(written[2].file, /\/\d+-finding\.md$/);
  for (const [i, w] of written.entries()) {
    const file = w.file.replace(".sandcastle/specs/", "");
    repo.git("checkout", "-q", w.branch);
    const all = await new FilesTracker(repo.root, command).issues();
    assert.equal(
      all.find((x) => x.number === w.number)?.title,
      titles[i],
      file,
    );
  }
});

test("landing=push lands on the base branch directly", async () => {
  const { repo, tracker } = fixture();
  const out = await landFinding(
    {
      tracker,
      forge: new NoneForge(repo.root, command),
      config: { landing: "push" },
    },
    finding(),
    "testing",
    "toddler",
    "main",
  );
  assert.equal(out.delivered?.state, "landed");
  assert.match(
    repo.git(
      "show",
      "main:.sandcastle/specs/4-testing-findings/issues/42-doctor-crashes.md",
    ),
    /found-by-testing/,
  );
});

test("landing=request hands the branch to the forge as a request", async () => {
  const { repo, tracker } = fixture();
  const seen: Delivery[] = [];
  const mainBefore = repo.git("rev-parse", "main");
  const forge = {
    base: async () => ({ branch: "main", ref: "main" }),
    request: { name: "pull request" },
    deliver: async (d: Delivery) => (
      seen.push(d),
      { state: "waiting", url: "u" }
    ),
  } as unknown as Forge;
  await landFinding(
    { tracker, forge, config: { landing: "request" } },
    finding(),
    "testing",
    "adult",
    "main",
  );
  assert.equal(seen[0].branch, "toddler/finding-42");
  assert.equal(repo.git("rev-parse", "main"), mainBefore);
  assert.doesNotMatch(
    repo.git("ls-tree", "-r", "--name-only", "main"),
    /findings/,
  );
  assert.match(
    repo.git(
      "show",
      `${seen[0].sha}:.sandcastle/specs/4-testing-findings/issues/42-doctor-crashes.md`,
    ),
    /adult/,
  );
});

test("configured labels are written, not the literal defaults", async () => {
  const { repo } = fixture();
  const tracker = new FilesTracker(repo.root, command, "ai-ready", "human");
  const a = await writeFindingFile(
    tracker,
    finding(),
    "testing",
    "toddler",
    "main",
  );
  const b = await writeFindingFile(
    tracker,
    finding("B"),
    "testing",
    "adult",
    "main",
  );
  assert.match(
    repo.git("show", `${a.sha}:${a.file}`),
    /labels: \[ai-ready, found-by-testing\]/,
  );
  assert.match(
    repo.git("show", `${b.sha}:${b.file}`),
    /labels: \[human, found-by-testing\]/,
  );
});

test("landing=hold still hands the branch to the forge", async () => {
  const { tracker } = fixture();
  const seen: Delivery[] = [];
  const forge = {
    base: async () => ({ branch: "main", ref: "main" }),
    deliver: async (d: Delivery) => (
      seen.push(d),
      { state: "waiting", url: "u" }
    ),
  } as unknown as Forge;
  const out = await landFinding(
    { tracker, forge, config: { landing: "hold" } },
    finding(),
    "testing",
    "toddler",
  );
  assert.equal(seen.length, 1);
  assert.equal(out.delivered?.state, "waiting");
});

test("a finding is numbered from the fetched ref and written again when the push moved", async () => {
  const { repo, tracker } = fixture();
  repo.git("push", "-q", "origin", "main");
  repo.git("checkout", "-q", "-b", "ahead");
  writeFileSync(
    join(repo.root, ".sandcastle/specs/3-other/issues/50-y.md"),
    "---\ntitle: Y\n---\n",
  );
  repo.git("add", ".");
  repo.git("commit", "-qm", "y");
  repo.git("push", "-q", "origin", "ahead:main");
  repo.git("checkout", "-q", "main");
  repo.git("fetch", "-q", "origin");
  const seen: Delivery[] = [];
  const forge = {
    base: async () => ({ branch: "main", ref: "origin/main" }),
    deliver: async (d: Delivery) => (
      seen.push(d),
      seen.length === 1 ? { state: "moved" } : { state: "landed" }
    ),
  } as unknown as Forge;
  const out = await landFinding(
    { tracker, forge, config: { landing: "push" } },
    finding(),
    "testing",
    "toddler",
    "main",
  );
  assert.equal(seen.length, 2);
  assert.equal(seen[0].base, "main");
  assert.equal(seen[0].issue, 51);
  assert.equal(out.number, 51);
  assert.equal(seen[1].issue, 51);
  assert.equal(
    repo.git("branch", "--list", "toddler/finding-*").trim(),
    "toddler/finding-51",
  );
});

test("a written finding keeps its key and regression link, and the tracker reads them back", async () => {
  const { tracker } = fixture();
  const print = { role: "testing", rule: "r", file: "a.ts", symbol: "s" };
  const a = await writeFindingFile(
    tracker,
    { ...finding(), fingerprint: print, regressionOf: 9 },
    "testing",
    "toddler",
    "main",
  );
  const text = (await import("node:child_process"))
    .execFileSync("git", ["show", `${a.sha}:${a.file}`], {
      cwd: (tracker as any).root,
    })
    .toString();
  assert.match(text, /Regression of #9\./);
  assert.equal(readKey(text), findingKey(print));
  await tracker.readFrom(baseAt(a.sha));
  const known = await tracker.knownIssues!();
  assert.equal(
    known.find((k) => k.number === a.number)?.key,
    findingKey(print),
  );
  assert.equal(known.find((k) => k.number === 41)?.state, "open");
});

test("every moved delivery discards its undelivered branch", async () => {
  const { repo, tracker } = fixture();
  const forge = {
    base: async () => ({ branch: "main", ref: "main" }),
    deliver: async () => ({ state: "moved" }),
  } as unknown as Forge;
  const out = await landFinding(
    { tracker, forge, config: { landing: "push" } },
    finding(),
    "testing",
    "toddler",
    "main",
  );
  assert.equal(out.delivered?.state, "moved");
  assert.equal(repo.git("branch", "--list", "toddler/finding-*").trim(), "");
});

test("an uncertain delivery retries the exact held commit", async () => {
  const { repo, tracker } = fixture();
  const print = { role: "testing", rule: "live-test", file: "a", symbol: "s" };
  const item = { ...finding(), fingerprint: print };
  const seen: Delivery[] = [];
  const forge = {
    base: async () => ({ branch: "main", ref: "main" }),
    deliver: async (d: Delivery) => {
      seen.push(d);
      if (seen.length === 1) throw new Error("request lookup failed");
      return { state: "waiting", url: "u" };
    },
  } as unknown as Forge;
  const deps = { tracker, forge, config: { landing: "request" as const } };
  await assert.rejects(
    landFinding(deps, item, "testing", "toddler", "main"),
    /request lookup failed/,
  );
  assert.equal(
    (await tracker.knownIssues()).some(
      (issue) => issue.key === findingKey(print),
    ),
    false,
  );
  await landFinding(deps, item, "testing", "toddler", "main");
  assert.equal(seen[1].sha, seen[0].sha);
  assert.equal(seen[1].branch, seen[0].branch);
  assert.equal(repo.git("rev-parse", seen[0].branch), seen[0].sha);
});

// Spec 12: a run leaves no toddler/* branch. An approved plan's branch only carries its commit to the delivery.
test("an approved plan leaves no branch behind, whether its delivery landed or threw", async () => {
  const { repo, tracker } = fixture();
  const changes = [{ issue: 41, priority: 2 }];
  await landPlan(
    { tracker, forge: new NoneForge(repo.root, command) },
    changes,
    "main",
  );
  assert.match(
    repo.git("show", "main:.sandcastle/specs/3-other/issues/41-x.md"),
    /priority: 2/,
  );
  const failing = {
    base: async () => ({ branch: "main", ref: "main" }),
    deliver: async () => {
      throw new Error("push failed");
    },
  } as unknown as Forge;
  await assert.rejects(
    landPlan({ tracker, forge: failing }, [{ issue: 41, priority: 3 }], "main"),
    /push failed/,
  );
  assert.equal(repo.git("branch", "--list", "toddler/plan-*"), "");
});
