import { baseAt } from "../../tracker-base.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  writeFile,
  rm,
  readFile,
  symlink,
} from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { command } from "../../../src/infrastructure/utils/index.ts";
import { FilesTracker } from "../../../src/adapters/tracker/index.ts";
import { CloseRefused } from "../../../src/adapters/tracker/index.ts";

test("files tracker reads a spec and its issues", async () => {
  const root = await mkdtemp(join(tmpdir(), "tracker-spec-"));
  try {
    const dir = join(root, ".sandcastle/specs/12-example");
    await mkdir(join(dir, "issues"), { recursive: true });
    await writeFile(join(dir, "spec.md"), "# Example spec\n\nDescription\n");
    await writeFile(
      join(dir, "issues/3-first.md"),
      "---\ntitle: First\nparent: 99\n---\nBody",
    );
    await writeFile(
      join(dir, "issues/4-second.md"),
      "---\nstatus: closed\n---\n",
    );
    assert.deepEqual(await new FilesTracker(root).spec(12), {
      id: 12,
      title: "Example spec",
      body: "# Example spec\n\nDescription\n",
      issues: [
        { number: 3, title: "First", state: "open" },
        { number: 4, title: "second", state: "closed" },
      ],
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("files tracker returns only open issues and resolves blocked_by against the open set", async () => {
  const root = await mkdtemp(join(tmpdir(), "tracker-test-"));
  try {
    const dir = join(root, ".sandcastle/specs/1-test/issues");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "1-closed.md"), "---\nstatus: closed\n---\n");
    await writeFile(
      join(dir, "2-open.md"),
      "---\nlabels: [toddler]\nblocked_by: [1]\n---\nBody",
    );
    await writeFile(
      join(dir, "3-blocked.md"),
      "---\nlabels: [toddler]\nblocked_by: [2]\n---\n",
    );
    const tracker = new FilesTracker(root);
    const issues = await tracker.issues();
    assert.deepEqual(
      issues.map((issue) => issue.number),
      [2, 3],
    );
    assert.deepEqual(Object.keys(issues[0]).sort(), [
      "body",
      "labels",
      "number",
      "title",
    ]);
    assert.equal(await tracker.blocked(issues[0]), false);
    assert.equal(await tracker.blocked(issues[1]), true);
    assert.deepEqual(await tracker.comments(issues[0]), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("files tracker parses issue frontmatter and validates issue files", async () => {
  const root = await mkdtemp(join(tmpdir(), "tracker-parse-"));
  const specs = join(root, ".sandcastle/specs");
  try {
    const dir = join(specs, "1-auth/issues");
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "3-fix-login.md"),
      "---\ntitle: Fix login\nlabels: [toddler, parallel-safe, blocked]\nblocked_by: [1, 2]\n---\nSteps here\n",
    );
    await writeFile(
      join(dir, "4-add-logout.md"),
      "---\nlabels: [toddler]\n---\nBody only",
    );
    await writeFile(join(specs, "1-auth/7-not-an-issue.md"), "ignored");
    const tracker = new FilesTracker(root);
    assert.deepEqual(await tracker.issues(), [
      {
        number: 3,
        title: "Fix login",
        body: "Steps here\n",
        labels: ["toddler", "parallel-safe", "blocked"],
      },
      {
        number: 4,
        title: "add logout",
        body: "Body only",
        labels: ["toddler"],
      },
    ]);
    const invalid = join(dir, "notes.md");
    await writeFile(invalid, "");
    await assert.rejects(tracker.issues(), /issue-number/);
    await rm(invalid);
    await writeFile(join(dir, "5.md"), "---\nblocked_by: [x]\n---\n");
    await assert.rejects(
      tracker.issues(),
      /blocked_by must list issue numbers/,
    );
    await rm(join(dir, "5.md"));
    await mkdir(join(specs, "auth/issues"), { recursive: true });
    await writeFile(join(specs, "auth/issues/6-fix.md"), "");
    await assert.rejects(tracker.issues(), /spec-number/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("files tracker names an issue's branch toddler/local-N", () => {
  assert.equal(new FilesTracker(".").branch(7), "toddler/local-7");
});

// A real repo with one commit on main; `commit` writes the issue file on a side branch and returns its SHA.
const file = ".sandcastle/specs/1-landing/issues/1-thing.md";
async function repo() {
  const root = await mkdtemp(join(tmpdir(), "tracker-close-"));
  const git = (...args: string[]) => {
    const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  await writeFile(join(root, "base"), "base");
  git("add", ".");
  git("commit", "-qm", "base");
  const commit = async (status: string) => {
    await mkdir(join(root, ".sandcastle/specs/1-landing/issues"), {
      recursive: true,
    });
    await writeFile(
      join(root, file),
      `---\ntitle: Thing\nstatus: ${status}\nblocked_by: []\n---\nBody status: open\n`,
    );
    git("add", ".");
    git("commit", "-qm", `issue ${status}`);
    return git("rev-parse", "HEAD");
  };
  return { root, git, commit };
}

test("close: one host commit on the reviewed SHA sets only the frontmatter status", async () => {
  const { root, git, commit } = await repo();
  try {
    const reviewed = await commit("open");
    const closed = await new FilesTracker(root, command).close(1, reviewed);
    assert.ok(closed);
    assert.equal(git("rev-parse", `${closed}^`), reviewed);
    assert.equal(
      git("log", "-1", "--format=%s %ae", closed),
      "Close local issue 1 t@example.com",
    );
    assert.equal(
      git("show", `${closed}:${file}`),
      "---\ntitle: Thing\nstatus: closed\nblocked_by: []\n---\nBody status: open",
    );
    assert.equal(git("worktree", "list").split("\n").length, 1);
    assert.equal(git("rev-parse", "HEAD"), reviewed);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("close: nothing when the file is already closed, a commit again after it was reverted", async () => {
  const { root, git, commit } = await repo();
  try {
    const tracker = new FilesTracker(root, command);
    const closedAlready = await commit("closed");
    assert.equal(await tracker.close(1, closedAlready), undefined);
    const reverted = await commit("open");
    const closed = await tracker.close(1, reverted);
    assert.equal(git("rev-parse", `${closed}^`), reverted);
    assert.match(git("show", `${closed}:${file}`), /^status: closed$/m);
    assert.equal(await tracker.close(2, reverted), undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("close: a file without frontmatter gains one", async () => {
  const { root, git } = await repo();
  try {
    await mkdir(join(root, ".sandcastle/specs/1-landing/issues"), {
      recursive: true,
    });
    await writeFile(join(root, file), "Just a body\n");
    git("add", ".");
    git("commit", "-qm", "plain");
    const closed = await new FilesTracker(root, command).close(
      1,
      git("rev-parse", "HEAD"),
    );
    assert.equal(
      git("show", `${closed}:${file}`),
      "---\nstatus: closed\n---\nJust a body",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("close: a symlinked issue file or specs directory is refused and the outside file is untouched", async () => {
  for (const link of ["issue file", "specs directory"] as const) {
    const { root, git } = await repo();
    // Its own temp dir: a fixed name collides with another suite running at once.
    const outside = await mkdtemp(join(tmpdir(), "toddler-outside-"));
    try {
      await mkdir(join(outside, "1-landing/issues"), { recursive: true });
      const secret = join(outside, "1-landing/issues/1-thing.md");
      const text = "---\nstatus: open\n---\nhost file\n";
      await writeFile(secret, text);
      await mkdir(join(root, ".sandcastle/specs/1-landing/issues"), {
        recursive: true,
      });
      if (link === "issue file") await symlink(secret, join(root, file));
      else {
        await rm(join(root, ".sandcastle/specs"), { recursive: true });
        await symlink(outside, join(root, ".sandcastle/specs"));
      }
      git("add", ".");
      git("commit", "-qm", "link");
      const reviewed = git("rev-parse", "HEAD");
      await assert.rejects(
        new FilesTracker(root, command).close(1, reviewed),
        (error) =>
          error instanceof CloseRefused &&
          /not a regular file/.test(error.message),
      );
      assert.equal(await readFile(secret, "utf8"), text);
      assert.equal(git("rev-parse", "HEAD"), reviewed);
      assert.equal(git("worktree", "list").split("\n").length, 1);
    } finally {
      await rm(outside, { recursive: true, force: true });
      await rm(root, { recursive: true, force: true });
    }
  }
});

test("close: an unparsable issue file is refused, not a stray error", async () => {
  const { root, git, commit } = await repo();
  try {
    await commit("open");
    await writeFile(join(root, file), "---\nblocked_by: [x]\n---\nBody\n");
    git("commit", "-qam", "bad");
    await assert.rejects(
      new FilesTracker(root, command).close(1, git("rev-parse", "HEAD")),
      (error) =>
        error instanceof CloseRefused && /blocked_by/.test(error.message),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("lineage still names the spec of an issue that is closed", async () => {
  const root = await mkdtemp(join(tmpdir(), "tracker-lineage-"));
  try {
    const dir = join(root, ".sandcastle/specs/7-done/issues");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "3-a.md"), "---\nstatus: closed\n---\n");
    const tracker = new FilesTracker(root);
    await tracker.issues();
    assert.equal(
      (await tracker.lineage({ number: 3, title: "", labels: [] })).spec,
      7,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("writeRepair commits a format-only repair on the base, read from it, leaving the checkout alone", async () => {
  const { root, git } = await repo();
  try {
    const dir = ".sandcastle/specs/1-s/issues";
    await mkdir(join(root, dir), { recursive: true });
    await writeFile(
      join(root, dir, "5-draft.md"),
      "---\ntitle: Draft\nassignee: sam\nblocked_by: [2]\n---\nOriginal body\n",
    );
    await writeFile(
      join(root, dir, "2-other.md"),
      "---\nlabels: [toddler]\n---\nx",
    );
    git("add", ".");
    git("commit", "-qm", "issues");
    const base = git("rev-parse", "HEAD");
    const tracker = new FilesTracker(root, command);
    await tracker.readFrom(baseAt(base));
    assert.deepEqual(
      (await tracker.drafts()).map((i) => i.number),
      [5],
    );
    const written = await tracker.writeRepair(
      5,
      {
        body: "Original body\n\n## What to build\nmore\n",
        addLabels: ["toddler"],
        blockedBy: [9, 2],
      },
      baseAt(base),
    );
    if (written === undefined)
      throw new Error("a files tracker commits its repair");
    assert.equal(git("status", "--porcelain"), "");
    assert.equal(git("rev-parse", "HEAD"), base);
    assert.equal(
      git("show", `${written.sha}:${dir}/5-draft.md`),
      "---\ntitle: Draft\nassignee: sam\nblocked_by: [2, 9]\nlabels: [toddler]\n---\nOriginal body\n\n## What to build\nmore",
    );
    await tracker.readFrom(baseAt(written.sha));
    assert.equal((await tracker.drafts()).length, 0);
    assert.deepEqual(
      (await tracker.issues()).find((i) => i.number === 5)?.labels,
      ["toddler"],
    );
    assert.equal(
      await tracker.writeRepair(
        5,
        { addLabels: ["toddler"], blockedBy: [9] },
        baseAt(written.sha),
      ),
      undefined,
    );
    assert.equal(git("worktree", "list").split("\n").length, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
