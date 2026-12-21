import { test } from "node:test";
import { baseAt } from "../../tracker-base.ts";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FilesTracker } from "../../../src/adapters/tracker/index.ts";
import { GitHubForge, GitLabForge } from "../../../src/adapters/forge/index.ts";
import { defaults, type Config } from "../../../src/domain/config/index.ts";
import { planChanges } from "../../../src/orchestration/planning/index.ts";
import { execFileSync } from "node:child_process";
import { withBlockedBy } from "../../../src/adapters/tracker/plan-apply.ts";

const config = {
  ...defaults,
  landing: "hold",
  repository: "o/r",
  verify: "",
} as Config;

test("planChanges lists only what the plan changes", () => {
  const plan = (order: [number, number, number[]][]) => ({
    order: order.map(([issue, priority, dependencies]) => ({
      issue,
      priority,
      dependencies,
      parallelSafe: true,
      reason: "r",
    })),
  });
  assert.deepEqual(
    planChanges(
      [
        { issue: 1, priority: 1, dependencies: [] },
        { issue: 2, priority: 2, dependencies: [] },
        { issue: 3, priority: 3, dependencies: [] },
      ],
      plan([
        [1, 1, []],
        [2, 3, [1]],
        [3, 2, []],
      ]),
    ),
    [
      { issue: 2, priority: 3, dependencies: [1] },
      { issue: 3, priority: 2 },
    ],
  );
});

async function files() {
  const root = await mkdtemp(join(tmpdir(), "apply-plan-"));
  const dir = join(root, ".sandcastle/specs/1-s/issues");
  await mkdir(dir, { recursive: true });
  const one = "---\ntitle: One\nlabels: [toddler]\n---\nBody one\n";
  const two =
    "---\ntitle: Two: x\nlabels: [toddler, parallel-safe]\nblocked_by: [1]\n---\nBody two\n";
  await writeFile(join(dir, "1-a.md"), one);
  await writeFile(join(dir, "2-b.md"), two);
  await writeFile(join(dir, "3-c.md"), "---\nstatus: closed\n---\n");
  const git = (...a: string[]) =>
    execFileSync("git", ["-C", root, ...a], { encoding: "utf8" }).trim();
  git("init", "-q");
  // Kept in the repository's config, not -c flags, so the tracker's own commit has an author on a runner with no global identity.
  git("config", "user.name", "t");
  git("config", "user.email", "t@example.com");
  git("add", "-A");
  git("commit", "-qm", "base");
  return { root, dir, one, two, git };
}

test("files tracker commits priority and dependencies on the base and keeps other fields", async () => {
  const { root, dir, one, git } = await files();
  try {
    const written = await new FilesTracker(root).writePlan(
      [
        { issue: 1, priority: 2 },
        { issue: 2, priority: 1, dependencies: [] },
      ],
      baseAt("HEAD"),
    );
    const show = (n: string) =>
      git("show", `${written.sha}:.sandcastle/specs/1-s/issues/${n}`);
    assert.equal(
      show("1-a.md"),
      "---\ntitle: One\nlabels: [toddler]\npriority: 2\n---\nBody one",
    );
    assert.equal(
      show("2-b.md"),
      "---\ntitle: Two: x\nlabels: [toddler, parallel-safe]\nblocked_by: []\npriority: 1\n---\nBody two",
    );
    assert.equal(git("rev-parse", `refs/heads/${written.branch}`), written.sha);
    // The checkout is untouched.
    assert.equal(await readFile(join(dir, "1-a.md"), "utf8"), one);
    assert.equal(git("status", "--porcelain"), "");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("files tracker checks issues against the base ref, not the checkout", async () => {
  const { root, dir, git } = await files();
  try {
    await writeFile(join(dir, "4-d.md"), "---\ntitle: D\n---\n");
    await assert.rejects(
      new FilesTracker(root).writePlan(
        [{ issue: 4, priority: 1 }],
        baseAt("HEAD"),
      ),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("files tracker rejects an invalid change set and writes nothing", async () => {
  const { root, git } = await files();
  try {
    const tracker = new FilesTracker(root);
    for (const bad of [
      [
        { issue: 1, priority: 1 },
        { issue: 99, priority: 2 },
      ],
      [
        { issue: 1, priority: 1 },
        { issue: 2, dependencies: [2] },
      ],
      [
        { issue: 1, priority: 1 },
        { issue: 3, priority: 2 },
      ],
      [{ issue: 1, priority: 0 }],
      [
        { issue: 1, dependencies: [2] },
        { issue: 2, dependencies: [1] },
      ],
    ])
      await assert.rejects(tracker.writePlan(bad, baseAt("HEAD")));
    assert.equal(git("for-each-ref", "refs/heads/toddler"), "");
    assert.equal(git("status", "--porcelain"), "");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("withBlockedBy removes or rewrites every Blocked by line", () => {
  const body = "a\nBlocked by: #4\nb\nBlocked by: #5\n";
  assert.equal(withBlockedBy(body, []), "a\nb\n");
  assert.equal(withBlockedBy(body, [7]), "a\nBlocked by: #7\nb\n");
});

test("GitHub applies labels and edges only, and an unknown issue writes nothing", async () => {
  const calls: string[][] = [];
  const seen = () => calls as string[][];
  const gh = async (_: string, args: string[] = []) => {
    const path = args.find((a) => a.startsWith("repos/")) ?? "";
    const method = args[args.indexOf("--method") + 1];
    if (method === "DELETE" || method === "POST") {
      calls.push(args);
      return "{}";
    }
    const n = Number(/issues\/(\d+)/.exec(path)?.[1]);
    if (path.includes("blocked_by"))
      return JSON.stringify([[{ number: 5, id: 500 }]]);
    if (n === 99) throw new Error("404");
    return JSON.stringify({
      id: n * 100,
      state: "open",
      labels: [{ name: "toddler" }, { name: "priority:9" }],
    });
  };
  const tracker = new GitHubForge(".", config, async () => "", gh).tracker!;
  await assert.rejects(
    tracker.writePlan!(
      [
        { issue: 1, priority: 1 },
        { issue: 2, dependencies: [99] },
      ],
      baseAt("HEAD"),
    ),
  );
  assert.equal(calls.length, 0);
  await tracker.writePlan!(
    [{ issue: 1, priority: 2, dependencies: [3] }],
    baseAt("HEAD"),
  );
  assert.deepEqual(
    calls.map((c) => [
      c[c.indexOf("--method") + 1],
      c.find((a) => a.startsWith("repos/")),
    ]),
    [
      ["DELETE", "repos/o/r/issues/1/labels/priority%3A9"],
      ["POST", "repos/o/r/issues/1/labels"],
      ["DELETE", "repos/o/r/issues/1/dependencies/blocked_by/500"],
      ["POST", "repos/o/r/issues/1/dependencies/blocked_by"],
    ],
  );
});

test("GitLab edits priority label, blocker line and links; an unknown issue writes nothing", async () => {
  const calls: string[][] = [];
  const seen = () => calls as string[][];
  const glab = async (_: string, args: string[] = []) => {
    const path = args[1];
    if (args.includes("-X") || args.includes("--method")) {
      calls.push(args);
      return "{}";
    }
    if (path.includes("/links"))
      return JSON.stringify([
        { link_type: "is_blocked_by", iid: 5, issue_link_id: 77 },
        { link_type: "is_blocked_by", iid: 4, issue_link_id: 78 },
      ]);
    const n = Number(/issues\/(\d+)/.exec(path)?.[1]);
    if (n === 99) throw new Error("404 not found");
    return JSON.stringify({
      iid: n,
      state: "opened",
      labels: ["workflow::ready", "priority:9"],
      description: "Spec: #1\nBlocked by: #5\nmore",
    });
  };
  const tracker = new GitLabForge(".", config, async () => "", glab).tracker!;
  await assert.rejects(
    tracker.writePlan!(
      [{ issue: 1 }, { issue: 2, dependencies: [99] }],
      baseAt("HEAD"),
    ),
  );
  assert.equal(calls.length, 0);
  await tracker.writePlan!(
    [{ issue: 1, priority: 2, dependencies: [3] }],
    baseAt("HEAD"),
  );
  assert.equal(calls.length, 3);
  const put = calls[0];
  assert.ok(put.includes("remove_labels=priority:9"));
  assert.ok(put.includes("add_labels=priority:2"));
  assert.ok(put.includes("description=Spec: #1\nBlocked by: #3\nmore"));
  assert.ok(calls[1][1].endsWith("links/77"));
  assert.ok(calls[2].includes("target_issue_iid=3"));
  // The link-only blocker #4 was never in the approved diff, so it survives.
  assert.ok(!calls.some((c) => c[1]?.endsWith("links/78")));
});

test("planChanges rejects a cycle that runs through an unchanged issue", () => {
  const entry = (issue: number, dependencies: number[]) => ({
    issue,
    priority: issue,
    dependencies,
    parallelSafe: true,
    reason: "r",
  });
  assert.throws(
    () =>
      planChanges(
        [
          { issue: 1, priority: 1, dependencies: [] },
          { issue: 2, priority: 2, dependencies: [1] },
        ],
        { order: [entry(1, [2]), entry(2, [1])] },
      ),
    /depend on itself/,
  );
});
