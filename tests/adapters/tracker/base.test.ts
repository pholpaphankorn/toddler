import { baseAt } from "../../tracker-base.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { command } from "../../../src/infrastructure/utils/index.ts";
import { FilesTracker } from "../../../src/adapters/tracker/index.ts";
import {
  issueFile,
  landingRepo,
  type LandingRepo,
} from "../../landing-repo.ts";

const text = (status: string) =>
  `---\ntitle: Thing\nlabels: [toddler]\nstatus: ${status}\nblocked_by: []\n---\nBody\n`;
const write = (repo: LandingRepo, status: string) => {
  mkdirSync(join(repo.root, ".sandcastle/specs/1-landing/issues"), {
    recursive: true,
  });
  writeFileSync(join(repo.root, issueFile), text(status));
};
const numbers = async (tracker: FilesTracker) =>
  (await tracker.issues()).map((issue) => issue.number);

async function withRepo(run: (repo: LandingRepo) => Promise<void>) {
  const repo = landingRepo();
  try {
    await run(repo);
  } finally {
    rmSync(repo.top, { recursive: true, force: true });
  }
}

test("files tracker: an uncommitted issue file is not read", async () => {
  await withRepo(async (repo) => {
    const tracker = new FilesTracker(repo.root, command);
    await tracker.readFrom(baseAt("refs/heads/main"));
    write(repo, "open");
    assert.deepEqual(await numbers(tracker), []);
    repo.git("add", ".");
    repo.git("commit", "-qm", "issue");
    await tracker.readFrom(baseAt("refs/heads/main"));
    assert.deepEqual(await numbers(tracker), [1]);
    writeFileSync(join(repo.root, issueFile), text("closed")); // an edit in progress
    assert.deepEqual(await numbers(tracker), [1]);
  });
});

test("files tracker: with a remote, an unpushed issue is not read, and a close merged on the remote is seen after the shared fetch", async () => {
  await withRepo(async (repo) => {
    const tracker = new FilesTracker(repo.root, command);
    await tracker.readFrom(baseAt("origin/main"));
    write(repo, "open");
    repo.git("add", ".");
    repo.git("commit", "-qm", "issue");
    assert.deepEqual(await numbers(tracker), [], "committed, not pushed");
    repo.git("push", "-q", "origin", "main");
    await tracker.readFrom(baseAt("origin/main"));
    assert.deepEqual(await numbers(tracker), [1]);
    // Another clone closes it on the remote; this checkout never pulls.
    const other = `${repo.top}/other`;
    repo.git("clone", "-q", `${repo.top}/remote`, other);
    writeFileSync(join(other, issueFile), text("closed"));
    const git = (...args: string[]) => command("git", args, { cwd: other });
    await git(
      "-c",
      "user.email=o@example.com",
      "-c",
      "user.name=o",
      "commit",
      "-qam",
      "close",
    );
    await git("push", "-q", "origin", "main");
    assert.deepEqual(await numbers(tracker), [1], "no fetch of its own");
    repo.git("fetch", "-q", "origin", "main"); // fill's base fetch
    await tracker.readFrom(baseAt("origin/main"));
    assert.deepEqual(await numbers(tracker), []);
    assert.equal(repo.git("show", `main:${issueFile}`).includes("open"), true);
  });
});

test("files tracker: with forge none, switching the checkout does not change what is read", async () => {
  await withRepo(async (repo) => {
    write(repo, "open");
    repo.git("add", ".");
    repo.git("commit", "-qm", "issue");
    const tracker = new FilesTracker(repo.root, command);
    await tracker.readFrom(baseAt("refs/heads/main"));
    repo.git("checkout", "-qb", "other");
    repo.git("rm", "-q", issueFile);
    repo.git("commit", "-qm", "drop");
    assert.deepEqual(await numbers(tracker), [1]);
  });
});
