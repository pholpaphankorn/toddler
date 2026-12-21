// Intent: an approved plan's priority decides which issue selection sees first, on every tracker, not only in a test double (spec 5 follow-up).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FilesTracker } from "../../../src/adapters/tracker/index.ts";
import { GitHubForge, GitLabForge } from "../../../src/adapters/forge/index.ts";
import { defaults, type Config } from "../../../src/domain/config/index.ts";

const config = {
  ...defaults,
  landing: "hold",
  repository: "o/r",
  verify: "",
} as Config;
const numbers = (issues: { number: number }[]) => issues.map((i) => i.number);

test("files tracker lists a planned issue ahead of lower numbers, then the unplanned by number", async () => {
  const root = await mkdtemp(join(tmpdir(), "priority-order-"));
  try {
    const dir = join(root, ".sandcastle/specs/1-s/issues");
    await mkdir(dir, { recursive: true });
    const file = (n: number, extra = "") =>
      writeFile(
        join(dir, `${n}-i.md`),
        `---\ntitle: Issue ${n}\nlabels: [toddler]\n${extra}---\nBody`,
      );
    await file(10);
    await file(11);
    await file(12, "priority: 1\n");
    await file(13, "priority: 2\n");
    assert.deepEqual(
      numbers(await new FilesTracker(root).issues()),
      [12, 13, 10, 11],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("GitHub lists a priority:N labelled issue first and reports its priority", async () => {
  const label = (...names: string[]) => names.map((name) => ({ name }));
  const gh = async () =>
    JSON.stringify([
      [
        { number: 10, title: "a", body: "", labels: label("toddler") },
        {
          number: 12,
          title: "c",
          body: "",
          labels: label("toddler", "priority:1"),
        },
        { number: 11, title: "b", body: "", labels: label("toddler") },
      ],
    ]);
  const issues = await new GitHubForge(
    "/repo",
    config,
    async () => "",
    gh,
  ).tracker.issues();
  assert.deepEqual(numbers(issues), [12, 10, 11]);
  assert.equal(issues[0].priority, 1);
  assert.equal(issues[1].priority, undefined);
});

test("GitLab lists a priority:N labelled issue first and reports its priority", async () => {
  const glab = async () =>
    JSON.stringify([
      { iid: 10, title: "a", description: "", labels: ["toddler"] },
      {
        iid: 12,
        title: "c",
        description: "",
        labels: ["toddler", "priority:1"],
      },
      { iid: 11, title: "b", description: "", labels: ["toddler"] },
    ]);
  const issues = await new GitLabForge(
    ".",
    config,
    async () => "",
    glab,
  ).tracker.issues();
  assert.deepEqual(numbers(issues), [12, 10, 11]);
  assert.equal(issues[0].priority, 1);
});
