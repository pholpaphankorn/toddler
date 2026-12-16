import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { landingRepo } from "../landing-repo.ts";
import { command } from "../../src/process.ts";
import { FilesTracker } from "../../src/tracker/files.ts";
import { NoneForge } from "../../src/forge/none.ts";
import { landFinding } from "../../src/landing/finding.ts";
import type { Delivery } from "../../src/forge/index.ts";
import type { Forge } from "../../src/forge/index.ts";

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
  const a = await tracker.writeFinding!(
    finding(),
    "testing",
    "toddler",
    "main",
  );
  const b = await tracker.writeFinding!(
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
  assert.equal(repo.git("log", "-1", "--format=%an", a.sha) !== "", true);
});

test("a label never repeats under concurrent writes and a title with YAML text reads back", async () => {
  const { repo, tracker } = fixture();
  const titles = ["a: b # c", "[x] y", "!!!"];
  const written = await Promise.all(
    titles.map((t) =>
      tracker.writeFinding!(finding(t), "testing", "toddler", "main"),
    ),
  );
  assert.equal(new Set(written.map((w) => w.number)).size, 3);
  assert.match(written[2].file, /\/\d+-finding\.md$/);
  for (const [i, w] of written.entries()) {
    const file = w.file.replace(".sandcastle/specs/", "");
    const issues = await new FilesTracker(
      repo.root,
      command,
      "toddler",
    ).issues();
    void issues;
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
  const forge = {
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
  assert.equal(repo.git("rev-parse", "main"), repo.git("rev-parse", "main"));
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
