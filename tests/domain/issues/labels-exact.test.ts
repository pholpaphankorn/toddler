import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitHubForge, GitLabForge } from "../../../src/adapters/forge/index.ts";
import { ready } from "../../../src/domain/issues/index.ts";
import { FilesTracker } from "../../../src/adapters/tracker/index.ts";
import { defaults, type Config } from "../../../src/domain/config/index.ts";

const config = {
  ...defaults,
  landing: "hold",
  repository: "owner/repo",
  remote: "origin",
} as Config;

test("files tracker: drafts are not picked but still block; Toddler is not toddler; Adult and Blocked do not hold", async () => {
  const root = await mkdtemp(join(tmpdir(), "tracker-case-"));
  try {
    const dir = join(root, ".sandcastle/specs/1-a/issues");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "1-draft.md"), "---\nlabels: []\n---\n");
    await writeFile(join(dir, "2-cased.md"), "---\nlabels: [Toddler]\n---\n");
    await writeFile(
      join(dir, "3-held.md"),
      "---\nlabels: [toddler, Adult, Blocked]\nblocked_by: [1]\n---\n",
    );
    await writeFile(
      join(dir, "4-adult.md"),
      "---\nlabels: [toddler, adult]\n---\n",
    );
    const tracker = new FilesTracker(root);
    const files = await tracker.issues();
    assert.deepEqual(
      files.filter((issue) => ready(issue, config)).map((i) => i.number),
      [3],
    );
    const held = files.find((issue) => issue.number === 3)!;
    assert.equal(await tracker.blocked(held), true, "a draft still blocks");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("forge trackers drop issues whose label is not an exact match", async () => {
  const github = await new GitHubForge(
    ".",
    config,
    async () => "",
    async () =>
      JSON.stringify([
        [
          { number: 1, title: "a", labels: [{ name: "Toddler" }] },
          {
            number: 2,
            title: "b",
            labels: [
              { name: "toddler" },
              { name: "Adult" },
              { name: "Blocked" },
            ],
          },
        ],
      ]),
  ).tracker.issues();
  assert.deepEqual(
    github.filter((issue) => ready(issue, config)).map((i) => i.number),
    [2],
  );
  assert.deepEqual(
    github.map((issue) => issue.number),
    [2],
  );
  const gitlabConfig = { ...config, forge: "gitlab" } as Config;
  const gitlab = await new GitLabForge(
    ".",
    gitlabConfig,
    async () => "",
    async () =>
      JSON.stringify([
        { iid: 1, title: "a", description: "", labels: ["Toddler"] },
        { iid: 2, title: "b", description: "", labels: ["toddler", "Adult"] },
      ]),
  ).tracker.issues();
  assert.deepEqual(
    gitlab.filter((issue) => ready(issue, gitlabConfig)).map((i) => i.number),
    [2],
  );
});
