import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture } from "../../runner-fixture.ts";
import { command } from "../../../src/infrastructure/utils/index.ts";
import { FilesTracker } from "../../../src/adapters/tracker/index.ts";
import { NoneForge } from "../../../src/adapters/forge/none.ts";
import { captureConsole } from "../../capture-console.ts";

// Spec 12: a run leaves no toddler/* branch behind. With forge none and the files tracker, each finding the host lands
// is committed on a toddler/finding-<number> branch first.

// A repository on main whose one toddler issue has no acceptance criteria, so the planning format gate lands an adult
// finding asking for them.
function vagueRepo() {
  const root = mkdtempSync(join(tmpdir(), "finding-branches-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "T");
  mkdirSync(join(root, ".sandcastle/specs/1-work/issues"), { recursive: true });
  writeFileSync(
    join(root, ".sandcastle/config.json"),
    JSON.stringify({ forge: "none", issues: "files" }),
  );
  writeFileSync(
    join(root, ".sandcastle/specs/1-work/spec.md"),
    "---\ntitle: Work\nlabels: []\nstatus: open\n---\n# Work\n",
  );
  writeFileSync(
    join(root, ".sandcastle/specs/1-work/issues/1-vague.md"),
    "---\ntitle: Vague\nlabels: [toddler]\nblocked_by: []\nparent: 1\nstatus: open\n---\n## What to build\n\nSomething.\n",
  );
  git("add", ".");
  git("commit", "-qm", "base");
  return { root, git };
}

// One run as `toddler run` makes it: the base is read first, then the run loop goes until it stops. `stopAfterLanding`
// stops the run as Ctrl+C does, right after the finding lands, before any later read of the base.
async function run(root: string, stopAfterLanding = false) {
  const forge = new NoneForge(root);
  const { runner } = fixture(
    { forge: "none", issues: "files", loops: ["implement-review"] },
    { root, git: () => command, tracker: new FilesTracker(root), forge },
  );
  const deliver = forge.deliver.bind(forge);
  forge.deliver = async (delivery) => {
    const delivered = await deliver(delivery);
    if (stopAfterLanding && delivery.branch.startsWith("toddler/finding-"))
      runner.control.stop();
    return delivered;
  };
  const quietLog = captureConsole();
  const quietError = captureConsole("error");
  try {
    return await runner.run(await runner.backlog.defaultBranch(), true);
  } finally {
    quietLog.restore();
    quietError.restore();
  }
}

const toddlerBranches = (git: (...args: string[]) => string) =>
  git("for-each-ref", "--format=%(refname:short)", "refs/heads/toddler/");

test("a run that lands a finding with forge none leaves no toddler/* branch", async () => {
  const { root, git } = vagueRepo();
  try {
    await run(root);
    // The format gate's finding landed on main as issue 2.
    assert.match(
      git("ls-tree", "-r", "--name-only", "main", "--", ".sandcastle/specs"),
      /\/issues\/2-[^/]+\.md/,
    );
    assert.equal(toddlerBranches(git), "");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a run stopped right after a finding lands leaves no toddler/* branch", async () => {
  const { root, git } = vagueRepo();
  try {
    const outcome = await run(root, true);
    assert.equal(outcome.stop.kind, "interrupted");
    assert.match(
      git("ls-tree", "-r", "--name-only", "main", "--", ".sandcastle/specs"),
      /\/issues\/2-[^/]+\.md/,
    );
    assert.equal(toddlerBranches(git), "");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
