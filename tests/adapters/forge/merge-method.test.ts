import { test } from "node:test";
import assert from "node:assert/strict";
import { GitHubForge, GitLabForge } from "../../../src/adapters/forge/index.ts";
import { defaults, type Config } from "../../../src/domain/config/index.ts";

type Method = NonNullable<Config["mergeMethod"]>;
const base = {
  ...defaults,
  landing: "request",
  repository: "owner/repo",
  verify: "",
} as Config;

// Raw `gh api repos/...` response of a repository that allows these methods.
const repoJson = (allowed: Method[]) =>
  JSON.stringify({
    allow_auto_merge: true,
    allow_merge_commit: allowed.includes("merge"),
    allow_squash_merge: allowed.includes("squash"),
    allow_rebase_merge: allowed.includes("rebase"),
  });

const github: [Method, Method[], string | RegExp][] = [
  ["merge", ["merge", "squash", "rebase"], "--merge"],
  ["squash", ["merge", "squash", "rebase"], "--squash"],
  ["rebase", ["merge", "squash", "rebase"], "--rebase"],
  ["rebase", ["merge", "squash"], /does not allow the rebase merge method/],
];

test("GitHub request adapter: each merge method is the flag of the merge call, an unsupported one is refused", async () => {
  for (const [mergeMethod, allowed, expected] of github) {
    const calls: string[][] = [];
    const forge = new GitHubForge(
      "/repo",
      { ...base, forge: "github", mergeMethod },
      async () => "",
      async (_, args = []) => {
        calls.push(args);
        if (args[0] === "repo")
          return JSON.stringify({
            nameWithOwner: "owner/repo",
            viewerPermission: "WRITE",
            viewerDefaultMergeMethod: "MERGE",
            defaultBranchRef: { name: "main" },
          });
        return args[0] === "api" ? repoJson(allowed) : "";
      },
    );
    if (typeof expected === "string") {
      await forge.enableAutoMerge("url", "abc");
      assert.deepEqual(calls.at(-1), [
        "pr",
        "merge",
        "url",
        "--auto",
        expected,
        "--match-head-commit",
        "abc",
      ]);
    } else {
      await assert.rejects(forge.enableAutoMerge("url", "abc"), expected);
      assert.ok(calls.every((call) => call[0] !== "pr"));
      const check = forge.doctorChecks({
        ...base,
        forge: "github",
        mergeMethod,
      })[0][1];
      await assert.rejects(check(), expected);
    }
  }
});

const gitlab: [Method, string[] | RegExp][] = [
  ["merge", ["--field", "squash=false"]],
  ["squash", ["--field", "squash=true"]],
  ["rebase", /rebase merge method is not supported/],
];

test("GitLab request adapter: squash is a flag on the merge call, rebase is refused", async () => {
  for (const [mergeMethod, expected] of gitlab) {
    const calls: string[][] = [];
    const config = { ...base, forge: "gitlab", mergeMethod } as Config;
    const forge = new GitLabForge(
      ".",
      config,
      async () => "",
      async (_, args = []) => {
        calls.push(args);
        return JSON.stringify({
          permissions: { project_access: { access_level: 40 } },
        });
      },
    );
    const url = "https://gitlab.com/g/p/-/merge_requests/7";
    if (Array.isArray(expected)) {
      await forge.enableAutoMerge(url, "abc");
      assert.deepEqual(calls, [
        [
          "api",
          `projects/${encodeURIComponent("owner/repo")}/merge_requests/7/merge`,
          "--method",
          "PUT",
          "--field",
          "auto_merge=true",
          ...expected,
          "--raw-field",
          "sha=abc",
        ],
      ]);
    } else {
      await assert.rejects(forge.enableAutoMerge(url, "abc"), expected);
      await assert.rejects(forge.doctorChecks(config)[0][1](), expected);
      assert.deepEqual(
        calls.filter((call) => call.includes("PUT")),
        [],
      );
    }
  }
});

test("a request without mergeMethod keeps the forge default on GitLab", async () => {
  const calls: string[][] = [];
  const forge = new GitLabForge(
    ".",
    { ...base, forge: "gitlab" } as Config,
    async () => "",
    async (_, args = []) => {
      calls.push(args);
      return "{}";
    },
  );
  await forge.enableAutoMerge("https://x/-/merge_requests/7", "abc");
  assert.ok(!calls[0].some((arg) => arg.startsWith("squash=")));
});
