import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FilesTracker } from "../../src/tracker/files.ts";
import { GitHubForge, GitLabForge } from "../../src/forge/index.ts";
import { defaults, type Config } from "../../src/config/index.ts";
import { planChanges } from "../../src/planning/index.ts";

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
  return { root, dir, one, two };
}

test("files tracker applies priority and dependencies and keeps other fields", async () => {
  const { root, dir } = await files();
  try {
    await new FilesTracker(root).applyPlan([
      { issue: 1, priority: 2 },
      { issue: 2, priority: 1, dependencies: [] },
    ]);
    assert.equal(
      await readFile(join(dir, "1-a.md"), "utf8"),
      "---\ntitle: One\nlabels: [toddler]\npriority: 2\n---\nBody one\n",
    );
    assert.equal(
      await readFile(join(dir, "2-b.md"), "utf8"),
      "---\ntitle: Two: x\nlabels: [toddler, parallel-safe]\nblocked_by: []\npriority: 1\n---\nBody two\n",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("files tracker rejects an invalid change set and changes nothing", async () => {
  const { root, dir, one, two } = await files();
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
        { issue: 2, dependencies: [3] },
      ],
      [{ issue: 1, priority: 0 }],
      [
        { issue: 1, dependencies: [2] },
        { issue: 2, dependencies: [1] },
      ],
    ])
      await assert.rejects(tracker.applyPlan(bad));
    assert.equal(await readFile(join(dir, "1-a.md"), "utf8"), one);
    assert.equal(await readFile(join(dir, "2-b.md"), "utf8"), two);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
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
    tracker.applyPlan!([
      { issue: 1, priority: 1 },
      { issue: 2, dependencies: [99] },
    ]),
  );
  assert.equal(calls.length, 0);
  await tracker.applyPlan!([{ issue: 1, priority: 2, dependencies: [3] }]);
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
    tracker.applyPlan!([{ issue: 1 }, { issue: 2, dependencies: [99] }]),
  );
  assert.equal(calls.length, 0);
  await tracker.applyPlan!([{ issue: 1, priority: 2, dependencies: [3] }]);
  assert.equal(calls.length, 3);
  const put = calls[0];
  assert.ok(put.includes("remove_labels=priority:9"));
  assert.ok(put.includes("add_labels=priority:2"));
  assert.ok(put.includes("description=Spec: #1\nBlocked by: #3\nmore"));
  assert.ok(calls[1][1].endsWith("links/77"));
  assert.ok(calls[2].includes("target_issue_iid=3"));
});
