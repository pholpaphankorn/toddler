import { test } from "node:test";
import { baseAt, writeFindingFile } from "../../tracker-base.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { landingRepo } from "../../landing-repo.ts";
import {
  command,
  type Command,
} from "../../../src/infrastructure/utils/index.ts";
import { FilesTracker } from "../../../src/adapters/tracker/index.ts";
import type { NewIssue } from "../../../src/adapters/tracker/index.ts";

// Direct tests of the files tracker's finding writes and adult history, read straight from git, with no Runner.

const finding = (
  title: string,
  fingerprint?: NewIssue["fingerprint"],
): NewIssue => ({
  title,
  steps: ["run doctor", "read output"],
  expected: "no crash",
  actual: "crash",
  acceptance: ["doctor exits 0"],
  fingerprint,
});

const crash = {
  role: "testing",
  rule: "crash",
  file: "src/doctor.ts",
  symbol: "run",
};

// A repository with one issue (41) under spec 3, read from main.
function findingRepo() {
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
  const base = repo.git("rev-parse", "HEAD");
  return { repo, base, tracker: new FilesTracker(repo.root, command) };
}

const refExists = (root: string, ref: string) =>
  spawnSync("git", ["show-ref", "--verify", "--quiet", ref], { cwd: root })
    .status === 0;

test("a finding is written as an issue file on the base, numbered above every issue, held by its own branch", async () => {
  const { repo, base, tracker } = findingRepo();
  const written = await writeFindingFile(
    tracker,
    finding("Doctor crashes"),
    "testing",
    "toddler",
    base,
  );
  assert.equal(written.number, 42);
  assert.equal(written.branch, "toddler/finding-42");
  assert.equal(repo.git("rev-parse", written.branch), written.sha);
  assert.equal(
    repo.git("rev-parse", "HEAD"),
    base,
    "the checkout's HEAD is untouched",
  );
  assert.equal(
    written.file,
    ".sandcastle/specs/4-testing-findings/issues/42-doctor-crashes.md",
  );
  const text = repo.git("show", `${written.sha}:${written.file}`);
  assert.match(
    text,
    /^---\ntitle: "Doctor crashes"\nlabels: \[toddler, found-by-testing\]\n/,
  );
  assert.match(
    text,
    /### Steps to reproduce\n\n1\. run doctor\n2\. read output/,
  );
});

test("a finding is numbered above a finding still held by another branch", async () => {
  const { base, tracker } = findingRepo();
  const first = await writeFindingFile(
    tracker,
    finding("Doctor crashes"),
    "testing",
    "toddler",
    base,
  );
  const second = await writeFindingFile(
    tracker,
    finding("Doctor hangs"),
    "testing",
    "toddler",
    base,
  );
  assert.equal(first.number, 42);
  assert.equal(second.number, 43);
  assert.equal(second.branch, "toddler/finding-43");
});

test("a pending finding is not a known issue until it is unmarked", async () => {
  const { repo, base, tracker } = findingRepo();
  const written = await writeFindingFile(
    tracker,
    finding("Doctor crashes"),
    "testing",
    "toddler",
    base,
  );
  await tracker.markFindingPending(written.branch, true);
  assert.ok(refExists(repo.root, "refs/toddler/pending/finding-42"));
  const known = async () =>
    (await tracker.knownIssues())
      .filter((k) => k.number === 42)
      .map((k) => [k.number, k.state, k.title]);
  assert.deepEqual(await known(), []);
  await tracker.markFindingPending(written.branch, false);
  assert.ok(!refExists(repo.root, "refs/toddler/pending/finding-42"));
  assert.deepEqual(await known(), [[42, "open", "Doctor crashes"]]);
});

test("a pending finding with the same fingerprint is returned again, not written under a second number", async () => {
  const { base, tracker } = findingRepo();
  const first = await writeFindingFile(
    tracker,
    finding("Doctor crashes", crash),
    "testing",
    "toddler",
    base,
  );
  await tracker.markFindingPending(first.branch, true);
  const again = await writeFindingFile(
    tracker,
    finding("Doctor crashes", crash),
    "testing",
    "toddler",
    base,
  );
  assert.deepEqual(again, first);
});

test("discarding a finding drops its branch and pending mark, so its number is free to take again", async () => {
  const { repo, base, tracker } = findingRepo();
  const first = await writeFindingFile(
    tracker,
    finding("Doctor crashes"),
    "testing",
    "toddler",
    base,
  );
  await tracker.markFindingPending(first.branch, true);
  await tracker.discardFinding(first.branch);
  assert.ok(!refExists(repo.root, "refs/heads/toddler/finding-42"));
  assert.ok(!refExists(repo.root, "refs/toddler/pending/finding-42"));
  const next = await writeFindingFile(
    tracker,
    finding("Doctor hangs"),
    "testing",
    "toddler",
    base,
  );
  assert.equal(next.number, 42);
});

// Spec 12: a run leaves no toddler/* branch. A finding's branch holds its number and its issue only until the base the
// tracker reads holds them.
test("reading a base that holds a finding deletes its branch; a finding off that base and a pending one keep theirs", async () => {
  const { repo, base, tracker } = findingRepo();
  const landed = await writeFindingFile(
    tracker,
    finding("Doctor crashes"),
    "testing",
    "toddler",
    base,
  );
  // Landed as forge none lands it: main fast-forwards to the finding's commit.
  repo.git("merge", "-q", "--ff-only", landed.sha);
  const off = await writeFindingFile(
    tracker,
    finding("Doctor hangs"),
    "testing",
    "toddler",
    "main",
  );
  const pending = await writeFindingFile(
    tracker,
    finding("Doctor leaks"),
    "testing",
    "toddler",
    "main",
  );
  // Landed, but its delivery failed after the push, so a retry delivers it again.
  repo.git("merge", "-q", "--ff-only", pending.sha);
  await tracker.markFindingPending(pending.branch, true);
  await tracker.readFrom(baseAt("main"));
  assert.deepEqual(
    repo
      .git("for-each-ref", "--format=%(refname:short)", "refs/heads/toddler/")
      .split("\n")
      .filter((branch) => branch.startsWith("toddler/finding-")),
    ["toddler/finding-43", "toddler/finding-44"],
  );
  // The base and the kept branch still give every finding to the dedupe and the next number.
  assert.deepEqual(
    (await tracker.knownIssues())
      .filter((k) => k.number >= 42)
      .map((k) => [k.number, k.title])
      .sort(),
    [
      [42, "Doctor crashes"],
      [43, "Doctor hangs"],
      [44, "Doctor leaks"],
    ],
  );
  const next = await writeFindingFile(
    tracker,
    finding("Doctor stalls"),
    "testing",
    "toddler",
    "main",
  );
  assert.equal(next.number, 45);
});

const findingBranchNames = (repo: { git: (...args: string[]) => string }) =>
  repo
    .git("for-each-ref", "--format=%(refname:short)", "refs/heads/toddler/")
    .split("\n")
    .filter((branch) => branch.startsWith("toddler/finding-"));

// A GitHub or GitLab request merged by squash or rebase lands a finding's issue file in new commits, never in the
// finding's own commit, so the base's history never holds that commit.
test("reading a base that squash- or rebase-merged a finding's request deletes its branch; an open request keeps its own", async () => {
  const { repo, base, tracker } = findingRepo();
  const squashed = await writeFindingFile(
    tracker,
    finding("Doctor crashes"),
    "testing",
    "toddler",
    base,
  );
  const rebased = await writeFindingFile(
    tracker,
    finding("Doctor hangs"),
    "testing",
    "toddler",
    base,
  );
  const open = await writeFindingFile(
    tracker,
    finding("Doctor leaks"),
    "testing",
    "toddler",
    base,
  );
  repo.git("merge", "-q", "--squash", squashed.branch);
  repo.git("commit", "-qm", "Add testing finding 42 (#7)");
  // A rebase merge commits the request's one commit again on the moved base.
  repo.git("cherry-pick", rebased.sha);
  // A person's own issue 44 at another path is not the open request's file.
  writeFileSync(
    join(repo.root, ".sandcastle/specs/3-other/issues/44-by-hand.md"),
    "---\ntitle: By hand\n---\n",
  );
  repo.git("add", ".");
  repo.git("commit", "-qm", "Add issue 44 by hand");
  await tracker.readFrom(baseAt("main"));
  assert.deepEqual(findingBranchNames(repo), [open.branch]);
});

// The dedupe reads a merged finding from the base, so a person closing it there makes a repeat a regression, not a skip.
test("a finding whose request was squash-merged is known as the base holds it, while its branch is still held", async () => {
  const { repo, base, tracker } = findingRepo();
  const written = await writeFindingFile(
    tracker,
    finding("Doctor crashes", crash),
    "testing",
    "toddler",
    base,
  );
  repo.git("merge", "-q", "--squash", written.branch);
  repo.git("commit", "-qm", "Add testing finding 42 (#7)");
  const file = join(repo.root, written.file);
  writeFileSync(
    file,
    readFileSync(file, "utf8").replace("status: open", "status: closed"),
  );
  repo.git("commit", "-qam", "Close issue 42");
  // With no base read yet, the tracker reads the checkout, and no base read has deleted the branch.
  assert.deepEqual(findingBranchNames(repo), [written.branch]);
  assert.deepEqual(
    (await tracker.knownIssues())
      .filter((k) => k.number === 42)
      .map((k) => [k.number, k.state, k.title]),
    [[42, "closed", "Doctor crashes"]],
  );
});

// Reading a base deletes landed finding branches while another caller may be listing them for the dedupe.
test("a finding whose branch is deleted while the known issues are read is still known", async () => {
  const { repo, base } = findingRepo();
  let armed = false;
  const git: Command = async (file, args = [], options) => {
    const out = await command(file, args, options);
    // Another reader deletes the branch right after this listing.
    if (armed && args[0] === "for-each-ref") {
      armed = false;
      repo.git("update-ref", "-d", "refs/heads/toddler/finding-42");
    }
    return out;
  };
  const tracker = new FilesTracker(repo.root, git);
  await writeFindingFile(
    tracker,
    finding("Doctor crashes"),
    "testing",
    "toddler",
    base,
  );
  await tracker.readFrom(baseAt(base));
  armed = true;
  assert.deepEqual(
    (await tracker.knownIssues())
      .filter((k) => k.number === 42)
      .map((k) => [k.number, k.state, k.title]),
    [[42, "open", "Doctor crashes"]],
  );
});

// A repository whose one adult issue file has the given history: each step is [epoch seconds, file text or undefined
// for a deletion]. Commits carry those times, so the tracker's git reads see real dates.
const T0 = 1_700_000_000;
const MIN = 60;
function adultRepo(steps: [number, string | undefined][]) {
  const root = mkdtempSync(join(tmpdir(), "tracker-history-"));
  const git = (...args: string[]) => {
    const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  const dir = join(root, ".sandcastle/specs/1-spec/issues");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "7-adult-thing.md");
  for (const [seconds, text] of steps) {
    if (text === undefined)
      git("rm", "-q", "-f", ".sandcastle/specs/1-spec/issues/7-adult-thing.md");
    else writeFileSync(file, text);
    git("add", "-A");
    spawnSync("git", ["commit", "-qm", "step", "--allow-empty"], {
      cwd: root,
      env: {
        ...process.env,
        GIT_AUTHOR_DATE: `${seconds} +0000`,
        GIT_COMMITTER_DATE: `${seconds} +0000`,
      },
    });
  }
  return root;
}

const labels = "labels: [toddler, adult]";

test("an adult issue reports when it opened, was first assigned and closed, from its file's commits", async () => {
  const root = adultRepo([
    [T0, `---\n${labels}\n---\nbody`],
    [T0 + 30 * MIN, `---\n${labels}\nassignee: sam\n---\nbody`],
    [T0 + 90 * MIN, `---\n${labels}\nassignee: sam\nstatus: closed\n---\nbody`],
  ]);
  const tracker = new FilesTracker(root);
  assert.deepEqual(await tracker.adultHistory("adult"), [
    {
      number: 7,
      opened: T0 * 1000,
      assigned: (T0 + 30 * MIN) * 1000,
      closed: (T0 + 90 * MIN) * 1000,
    },
  ]);
});

test("only issues carrying the asked label are adult history", async () => {
  const root = adultRepo([[T0, "---\nlabels: [toddler]\n---\nbody"]]);
  assert.deepEqual(await new FilesTracker(root).adultHistory("adult"), []);
});

test("an adult issue whose file was deleted is closed when it went; one recorded as closed is not read again", async () => {
  const root = adultRepo([
    [T0, `---\n${labels}\n---\nbody`],
    [T0 + 60 * MIN, undefined],
  ]);
  const tracker = new FilesTracker(root);
  assert.deepEqual(await tracker.adultHistory("adult"), [
    { number: 7, opened: T0 * 1000, closed: (T0 + 60 * MIN) * 1000 },
  ]);
  assert.deepEqual(
    await tracker.adultHistory("adult", () => new Set(["closed"])),
    [],
  );
});
