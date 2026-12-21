import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";

test("none forge doctor reports landing", async () => {
  const { NoneForge } = await import("../../../src/adapters/forge/index.ts");
  const forge = new NoneForge(".");
  for (const landing of ["hold", "request"] as const) {
    const [name, check] = forge.doctorChecks({ ...config, landing })[0];
    assert.equal(
      `OK ${name}: ${await check()}`,
      `OK Forge: none (nothing pushed; landing ${landing})`,
    );
  }
});
import { join } from "node:path";
import {
  GitHubForge,
  GitLabForge,
  NoneForge,
  PushFailed,
} from "../../../src/adapters/forge/index.ts";
import { ready } from "../../../src/domain/issues/index.ts";
import { FilesTracker } from "../../../src/adapters/tracker/index.ts";
import { defaults, type Config } from "../../../src/domain/config/index.ts";

const config = {
  ...defaults,
  landing: "hold",
  repository: "owner/repo",
  issueLabel: "ready now",
  remote: "origin",
} as Config;

test("forge setup creates missing labels, reports failures, and is idempotent", async () => {
  for (const kind of ["github", "gitlab"] as const) {
    const existing = new Map<string, string>(
      kind === "gitlab" ? [["parallel-safe", "original"]] : [],
    );
    const created: string[] = [];
    let fail = true;
    const run = async (_: string, args: string[] = []) => {
      if (args.includes("POST")) {
        const name = args.find((arg) => arg.startsWith("name="))!.slice(5);
        created.push(name);
        if (name === "adult" && fail) throw new Error("denied");
        existing.set(name, "new");
        return "{}";
      }
      return kind === "github"
        ? [...existing.keys()]
            .map((name) => JSON.stringify({ name }))
            .join("\n")
        : JSON.stringify([...existing.keys()].map((name) => ({ name })));
    };
    const cfg = {
      ...config,
      forge: kind,
      issueLabel: "toddler",
      issues: "forge",
    } as Config;
    const forge =
      kind === "github"
        ? new GitHubForge(".", cfg, async () => "", run)
        : new GitLabForge(".", cfg, async () => "", run);
    assert.deepEqual(await forge.setupLabels!(), [
      { name: "adult", operation: "create" },
    ]);
    assert.deepEqual(
      created,
      kind === "github"
        ? ["toddler", "parallel-safe", "adult", "blocked", "on-hold"]
        : ["toddler", "adult", "blocked", "on-hold"],
    );
    if (kind === "gitlab")
      assert.equal(existing.get("parallel-safe"), "original");
    fail = false;
    created.length = 0;
    assert.deepEqual(await forge.setupLabels!(), []);
    assert.deepEqual(created, ["adult"]);
    created.length = 0;
    assert.deepEqual(await forge.setupLabels!(), []);
    assert.deepEqual(created, []);
  }
});

test("GitHub reports casing conflicts and doctor rejects the canonical mismatch", async () => {
  const cfg = { ...config, issueLabel: "toddler", issues: "forge" } as Config;
  const created: string[] = [];
  const run = async (_: string, args: string[] = []) => {
    if (args.includes("POST")) {
      created.push(args.find((arg) => arg.startsWith("name="))!.slice(5));
      return "{}";
    }
    if (args[1].includes("?per_page")) return JSON.stringify({ name: "Adult" });
    return JSON.stringify({
      name: args[1].endsWith("adult") ? "Adult" : "toddler",
    });
  };
  const forge = new GitHubForge(".", cfg, async () => "", run);
  assert.ok(
    (await forge.setupLabels!()).some((failure) => failure.name === "adult"),
  );
  assert.ok(!created.includes("adult"));
  await assert.rejects(
    forge
      .doctorChecks(cfg)
      .find(([name]) => name === "Label adult")![1](),
    /adult/i,
  );
});

test("GitLab loads labels once per setup and doctor phase", async () => {
  const cfg = { ...config, issues: "forge" } as Config;
  let lists = 0;
  const names = [
    cfg.issueLabel,
    cfg.parallelLabel,
    cfg.adultLabel,
    ...cfg.blockedLabels,
  ];
  const run = async (_: string, args: string[] = []) => {
    if (args[1].includes("/labels?")) {
      lists++;
      return JSON.stringify(names.map((name) => ({ name })));
    }
    return "{}";
  };
  const forge = new GitLabForge(".", cfg, async () => "", run);
  await forge.setupLabels!();
  assert.equal(lists, 1);
  const checks = forge
    .doctorChecks(cfg)
    .filter(([name]) => name === "Issue label" || name.startsWith("Label "));
  await Promise.all(checks.map(([, check]) => check()));
  assert.equal(lists, 2);
});

test("GitLab setup and doctor match numeric labels by name, not ID", async () => {
  const cfg = {
    ...config,
    issueLabel: "123",
    adultLabel: "456",
    issues: "forge",
  } as Config;
  const created: string[] = [];
  const run = async (_: string, args: string[] = []) => {
    if (args.includes("POST")) {
      created.push(args.find((arg) => arg.startsWith("name="))!.slice(5));
      return "{}";
    }
    if (args[1].includes("/labels/"))
      return JSON.stringify({ id: 123, name: "unrelated" });
    return JSON.stringify([{ id: 123, name: "unrelated" }]);
  };
  const forge = new GitLabForge(".", cfg, async () => "", run);
  const checks = forge.doctorChecks(cfg);
  await assert.rejects(checks.find(([name]) => name === "Issue label")![1]());
  await assert.rejects(checks.find(([name]) => name === "Label 456")![1]());
  await forge.setupLabels!();
  assert.ok(created.includes("123"));
  assert.ok(created.includes("456"));
});

test("setup reports lookup failures without attempting creation", async () => {
  for (const kind of ["github", "gitlab"] as const) {
    const calls: string[][] = [];
    const run = async (_: string, args: string[] = []) => {
      calls.push(args);
      if (args.includes("POST")) return "{}";
      throw new Error("503 unavailable");
    };
    const cfg = { ...config, forge: kind, issues: "forge" } as Config;
    const forge =
      kind === "github"
        ? new GitHubForge(".", cfg, async () => "", run)
        : new GitLabForge(".", cfg, async () => "", run);
    const failures = await forge.setupLabels!();
    assert.ok(
      failures.some((failure) => JSON.stringify(failure).includes("ready now")),
    );
    assert.ok(
      failures.some((failure) => JSON.stringify(failure).includes("lookup")),
    );
    assert.equal(calls.filter((args) => args.includes("POST")).length, 0);
  }
});

test("GitHub: a closed request still counts for hasRequest, and requests are pull requests", async () => {
  const forge = new GitHubForge(
    ".",
    config,
    async () => "",
    async (_, args = []) =>
      JSON.stringify(args.includes("closed") ? [{ state: "CLOSED" }] : []),
  );
  assert.equal(forge.request.name, "pull request");
  assert.equal(await forge.hasRequest("closed"), true);
  assert.equal(await forge.hasRequest("fresh"), false);
});

test("NoneForge has no request and hasRequest is false", async () => {
  const forge = new NoneForge(".");
  assert.equal(forge.request, undefined);
  assert.equal(await forge.hasRequest(), false);
});

test("GitHub reads only direct sub-issues in one GraphQL call", async () => {
  const calls: string[][] = [];
  const tracker = new GitHubForge(
    ".",
    config,
    async () => "",
    async (_, args = []) => {
      calls.push(args);
      return JSON.stringify({
        data: {
          repository: {
            issue: {
              number: 12,
              title: "Spec",
              body: "Text",
              subIssues: {
                nodes: [
                  {
                    number: 3,
                    title: "Child",
                    state: "OPEN",
                    subIssues: {
                      nodes: [{ number: 4, title: "Nested", state: "CLOSED" }],
                    },
                  },
                ],
              },
            },
          },
        },
      });
    },
  ).tracker;
  assert.deepEqual(await tracker.spec(12), {
    id: 12,
    title: "Spec",
    body: "Text",
    issues: [{ number: 3, title: "Child", state: "open" }],
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1], "graphql");
});

test("doctor checks the configured issue label only for forge issues", async () => {
  const gh = async (_: string, args: string[] = []) => {
    if (args[0] === "api") throw new Error("label not found");
    return "";
  };
  const forge = new GitHubForge("/repo", config, async () => "", gh);
  const checks = forge.doctorChecks(config);
  assert.equal(checks[1][0], "Issue label");
  await assert.rejects(checks[1][1](), /label not found/);
  assert.equal(forge.doctorChecks({ ...config, issues: "files" }).length, 1);
  const present = new GitHubForge(
    "/repo",
    config,
    async () => "",
    async () => JSON.stringify({ name: "ready now" }),
  );
  assert.equal(await present.doctorChecks(config)[1][1](), "ready now");
});

test("GitHub doctor fails on open spec children missing the issue label", async () => {
  const node = (number: number, labels: string[], parent?: string) => ({
    number,
    labels: { nodes: labels.map((name) => ({ name })) },
    parent: parent ? { number: 1, state: parent } : null,
  });
  const page = (nodes: unknown[]) => ({
    data: { repository: { issues: { nodes } } },
  });
  let pages: unknown = [];
  const calls: string[][] = [];
  const forge = new GitHubForge(
    "/repo",
    config,
    async () => "",
    async (_, args = []) => {
      calls.push(args);
      if (pages instanceof Error) throw pages;
      return JSON.stringify(pages);
    },
  );
  const [name, check] = forge.doctorChecks(config)[2];
  assert.equal(name, "Spec children");
  pages = [
    page([
      node(1, [], "OPEN"), // nested: the spec is itself a child
      node(2, ["ready now"], "OPEN"),
      node(3, [], "CLOSED"), // closed spec
      node(4, []), // no spec
      node(5, ["adult"], "OPEN"),
      node(6, ["Blocked"], "OPEN"),
    ]),
    page([node(7, [], "OPEN")]),
  ];
  await assert.rejects(check(), {
    message: "3 missing ready now: #1, #6, #7",
  });
  assert.deepEqual(calls[0].slice(0, 4), [
    "api",
    "graphql",
    "--paginate",
    "--slurp",
  ]);
  pages = [
    page(
      Array.from({ length: 13 }, (_, index) => node(20 + index, [], "OPEN")),
    ),
  ];
  await assert.rejects(check(), {
    message:
      "13 missing ready now: #20, #21, #22, #23, #24, #25, #26, #27, #28, #29 (+3 more)",
  });
  pages = [page([node(2, ["ready now"], "OPEN"), node(5, ["adult"], "OPEN")])];
  assert.equal(await check(), "1 open, all labelled ready now");
  pages = new Error("gh: rate limit exceeded");
  await assert.rejects(check(), /rate limit exceeded/);
  pages = [{ errors: [{ message: "Field 'parent' doesn't exist" }] }];
  await assert.rejects(check(), /Field 'parent' doesn't exist/);
});

test("GitHub tracker normalizes issues and checks all native blockers and comments", async () => {
  const calls: string[][] = [];
  const gh = async (_: string, args: string[] = []) => {
    calls.push(args);
    if (args[3]?.includes("dependencies"))
      return JSON.stringify([[{ state: "closed" }, { state: "open" }]]);
    if (args[3]?.includes("comments"))
      return JSON.stringify([[{ body: "first" }], [{ body: "second" }]]);
    return JSON.stringify([
      [
        {
          number: 9,
          title: "Nine",
          body: null,
          labels: [{ name: config.issueLabel }, { name: "parallel-safe" }],
        },
        { number: 1, pull_request: {} },
      ],
      [
        {
          number: 2,
          title: "Two",
          body: "body",
          labels: [{ name: config.issueLabel }],
        },
      ],
      [{ number: 3, title: "Cased", body: "", labels: [{ name: "Toddler" }] }],
    ]);
  };
  const tracker = new GitHubForge("/repo", config, async () => "", gh).tracker;
  const issues = await tracker.issues();
  assert.deepEqual(issues, [
    {
      number: 2,
      title: "Two",
      body: "body",
      labels: [config.issueLabel],
      assignees: [],
    },
    {
      number: 9,
      title: "Nine",
      body: null,
      labels: [config.issueLabel, "parallel-safe"],
      assignees: [],
    },
  ]);
  assert.equal(await tracker.blocked(issues[0]), true);
  assert.deepEqual(await tracker.comments(issues[0]), ["first", "second"]);
  assert.ok(calls[0][3].includes("labels=ready%20now"));
  assert.ok(calls[1][3].includes("issues/2/dependencies/blocked_by"));
});

test("GitHub forge fetches the base, finds open or merged requests and creates a request", async () => {
  const calls: string[][] = [];
  let states = [
    { url: "closed", state: "CLOSED" },
    { url: "merged", state: "MERGED" },
  ];
  const git = async (_: string, args: string[] = []) => {
    calls.push(["git", ...args]);
    return "";
  };
  const gh = async (_: string, args: string[] = []) => {
    calls.push(["gh", ...args]);
    if (args[0] === "repo")
      return JSON.stringify({
        defaultBranchRef: { name: "main" },
        nameWithOwner: "owner/repo",
        viewerPermission: "WRITE",
      });
    if (args[1] === "list") return JSON.stringify(states);
    if (args[1] === "create") {
      assert.equal(
        await readFile(args[args.indexOf("--body-file") + 1], "utf8"),
        "body",
      );
      return "url";
    }
    return "";
  };
  const forge = new GitHubForge("/repo", config, git, gh);
  assert.deepEqual(await forge.base(), { branch: "main", ref: "origin/main" });
  assert.deepEqual(await forge.findRequest("branch"), {
    url: "merged",
    open: false,
  });
  states = [{ url: "open", state: "OPEN" }];
  assert.deepEqual(await forge.findRequest("branch"), {
    url: "open",
    open: true,
  });
  assert.equal(
    await forge.openRequest({
      branch: "branch",
      sha: "abc",
      base: "main",
      title: "title",
      body: "body",
    }),
    "url",
  );
  // deliver pushes first; opening a request never pushes.
  assert.ok(!calls.some((call) => call.includes("push")));
  assert.ok(calls.some((call) => call.join(" ") === "git fetch origin main"));
  assert.match(
    await forge.doctorChecks(config)[0][1](),
    /owner\/repo, base main, WRITE/,
  );
});

test("GitHub uses an allowed merge method for noninteractive auto-merge and clean PRs", async () => {
  const calls: string[][] = [];
  const forge = new GitHubForge(
    "/repo",
    config,
    async () => "",
    async (_, args = []) => {
      calls.push(args);
      if (args[0] === "api")
        return JSON.stringify({
          allow_merge_commit: true,
          allow_squash_merge: true,
          allow_rebase_merge: false,
        });
      if (args[0] === "repo")
        return JSON.stringify({ viewerDefaultMergeMethod: "SQUASH" });
      if (!args.includes("--squash"))
        throw new Error("noninteractive gh requires a merge method");
      if (args.includes("--auto")) throw new Error("clean status");
      return "";
    },
  );
  await forge.enableAutoMerge("url", "abc");
  assert.deepEqual(calls, [
    ["api", "repos/owner/repo"],
    ["repo", "view", "owner/repo", "--json", "viewerDefaultMergeMethod"],
    ["pr", "merge", "url", "--auto", "--squash", "--match-head-commit", "abc"],
    ["pr", "merge", "url", "--squash", "--match-head-commit", "abc"],
  ]);
});

test("GitHub forge merges immediately when auto-merge has no pending checks", async () => {
  const calls: string[][] = [];
  const forge = new GitHubForge(
    "/repo",
    config,
    async () => "",
    async (_, args = []) => {
      calls.push(args);
      if (args[0] === "api")
        return JSON.stringify({ allow_merge_commit: true });
      if (args[0] === "repo")
        return JSON.stringify({ viewerDefaultMergeMethod: "MERGE" });
      if (args.includes("--auto")) throw new Error("clean status");
      return "";
    },
  );
  await forge.enableAutoMerge("https://example.com/pr/1", "abc");
  assert.deepEqual(calls, [
    ["api", "repos/owner/repo"],
    ["repo", "view", "owner/repo", "--json", "viewerDefaultMergeMethod"],
    [
      "pr",
      "merge",
      "https://example.com/pr/1",
      "--auto",
      "--merge",
      "--match-head-commit",
      "abc",
    ],
    [
      "pr",
      "merge",
      "https://example.com/pr/1",
      "--merge",
      "--match-head-commit",
      "abc",
    ],
  ]);
});

test("GitHub enables auto-merge and propagates refusals", async () => {
  const calls: string[][] = [];
  let refuse = false;
  const forge = new GitHubForge(
    "/repo",
    config,
    async () => "",
    async (_, args = []) => {
      calls.push(args);
      if (args[0] === "api")
        return JSON.stringify({ allow_merge_commit: true });
      if (args[0] === "repo")
        return JSON.stringify({ viewerDefaultMergeMethod: "MERGE" });
      if (refuse) throw new Error("auto-merge is not allowed");
      return "";
    },
  );
  await forge.enableAutoMerge("url", "abc");
  assert.deepEqual(calls, [
    ["api", "repos/owner/repo"],
    ["repo", "view", "owner/repo", "--json", "viewerDefaultMergeMethod"],
    ["pr", "merge", "url", "--auto", "--merge", "--match-head-commit", "abc"],
  ]);
  refuse = true;
  await assert.rejects(forge.enableAutoMerge("url", "abc"), /not allowed/);
  assert.equal(calls.length, 6);
});

test("doctor requires GitHub auto-merge only when configured", async () => {
  let allowed = false;
  const calls: string[][] = [];
  const forge = new GitHubForge(
    "/repo",
    config,
    async () => "",
    async (_, args = []) => {
      calls.push(args);
      if (args[0] === "api")
        return JSON.stringify({ allow_auto_merge: allowed });
      assert.deepEqual(args, [
        "repo",
        "view",
        "owner/repo",
        "--json",
        "nameWithOwner,viewerPermission,defaultBranchRef",
      ]);
      return JSON.stringify({
        nameWithOwner: "owner/repo",
        viewerPermission: "WRITE",
        defaultBranchRef: { name: "main" },
      });
    },
  );
  await forge.doctorChecks(config)[0][1]();
  assert.equal(calls.length, 1);
  await assert.rejects(
    forge.doctorChecks({ ...config, landing: "request" })[0][1](),
    /does not allow auto-merge/,
  );
  assert.deepEqual(calls[2], ["api", "repos/owner/repo"]);
  allowed = true;
  await forge.doctorChecks({ ...config, landing: "request" })[0][1]();
});

// One raw `gh pr list --json` row per poll state, plus the precedence overlaps.
const open = {
  url: "pr",
  state: "OPEN",
  headRefOid: "abc",
  mergeable: "MERGEABLE",
  mergeStateStatus: "BLOCKED",
  reviewDecision: "APPROVED",
  autoMergeRequest: { mergeMethod: "MERGE" },
  statusCheckRollup: [],
};
const actionsFailed = {
  __typename: "CheckRun",
  name: "test",
  status: "COMPLETED",
  conclusion: "FAILURE",
  detailsUrl: "https://github.com/owner/repo/actions/runs/7/job/42",
};
const otherFailed = {
  __typename: "StatusContext",
  context: "ci/external",
  state: "ERROR",
  targetUrl: "https://ci.example/build/9",
};
const running = { __typename: "CheckRun", name: "lint", status: "IN_PROGRESS" };
const passed = {
  __typename: "CheckRun",
  name: "lint",
  status: "COMPLETED",
  conclusion: "SUCCESS",
};
const failing = { statusCheckRollup: [passed, actionsFailed, otherFailed] };
// `gh run view --log-failed` output: job, step and timestamp prefix plus colour, both cut by logTail.
const rawLog =
  "test\tRun tests\t2026-11-26T10:00:00.0000000Z \x1b[31mnot ok 1 - adds\x1b[0m\n";
const ciFailed = {
  state: "ci-failed",
  checks: [
    {
      name: "test",
      link: actionsFailed.detailsUrl,
      tail: "not ok 1 - adds",
    },
    { name: "ci/external", link: otherFailed.targetUrl },
  ],
};
const pollRows: [string, object[], object][] = [
  ["no request", [], { state: "none" }],
  ["merged", [{ url: "pr", state: "MERGED" }], { state: "landed" }],
  [
    "merged beside a closed one",
    [
      { url: "old", state: "CLOSED" },
      { url: "pr", state: "MERGED" },
    ],
    { state: "landed" },
  ],
  ["closed", [{ ...open, state: "CLOSED" }], { state: "closed" }],
  [
    "closed + conflict",
    [{ ...open, state: "CLOSED", mergeable: "CONFLICTING" }],
    { state: "closed" },
  ],
  [
    "review required",
    [{ ...open, reviewDecision: "REVIEW_REQUIRED" }],
    { state: "review-required" },
  ],
  [
    "changes requested",
    [{ ...open, reviewDecision: "CHANGES_REQUESTED" }],
    { state: "review-required" },
  ],
  [
    "review required + ci-failed",
    [{ ...open, reviewDecision: "REVIEW_REQUIRED", ...failing }],
    { state: "review-required" },
  ],
  [
    "conflict",
    [{ ...open, mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" }],
    { state: "conflict" },
  ],
  [
    "conflict + ci-failed",
    [{ ...open, mergeable: "CONFLICTING", ...failing }],
    { state: "conflict" },
  ],
  ["behind", [{ ...open, mergeStateStatus: "BEHIND" }], { state: "behind" }],
  [
    "behind + ci-failed",
    [{ ...open, mergeStateStatus: "BEHIND", ...failing }],
    { state: "behind" },
  ],
  ["ci-failed", [{ ...open, ...failing }], ciFailed],
  [
    "ci-failed with auto-merge off",
    [{ ...open, ...failing, autoMergeRequest: null }],
    ciFailed,
  ],
  [
    "a failed check while another still runs",
    [{ ...open, statusCheckRollup: [actionsFailed, running] }],
    { state: "waiting" },
  ],
  [
    "auto-merge off",
    [{ ...open, mergeStateStatus: "CLEAN", autoMergeRequest: null }],
    { state: "auto-merge-off" },
  ],
  [
    "CI pending",
    [{ ...open, statusCheckRollup: [running] }],
    { state: "waiting" },
  ],
  [
    "mergeable null",
    [{ ...open, mergeable: null, autoMergeRequest: null, ...failing }],
    { state: "waiting" },
  ],
  [
    "another head is reported, not judged",
    [{ ...open, headRefOid: "foreign", ...failing }],
    ciFailed,
  ],
  [
    "mergeable unknown",
    [{ ...open, mergeable: "UNKNOWN" }],
    { state: "waiting" },
  ],
];
for (const [name, requests, expected] of pollRows)
  test(`GitHub poll: ${name}`, async () => {
    const calls: string[] = [];
    const forge = new GitHubForge(
      "/repo",
      config,
      async () => "",
      async (_, args = []) => {
        calls.push(args.join(" "));
        if (args[0] === "run") return rawLog;
        return JSON.stringify(requests);
      },
    );
    const { head, ...polled } = await forge.poll({
      branch: "branch",
      sha: "abc",
      base: "main",
    });
    assert.deepEqual(polled, expected);
    // An open request reports its head; landing decides whether it is toddler's.
    const reported = requests as { state: string; headRefOid?: string }[];
    assert.equal(
      head,
      reported.some((item) => item.state === "MERGED")
        ? undefined
        : reported.find((item) => item.state === "OPEN")?.headRefOid,
    );
    assert.equal(
      calls[0],
      "pr list --repo owner/repo --head branch --state all --json url,state,headRefOid,mergeable,mergeStateStatus,reviewDecision,autoMergeRequest,statusCheckRollup",
    );
    // Logs are read only for failing GitHub Actions jobs, only on ci-failed.
    assert.deepEqual(
      calls.slice(1),
      expected === ciFailed
        ? ["run view --repo owner/repo --job 42 --log-failed"]
        : [],
    );
  });
test("GitHub poll: an expired Actions log keeps name and link", async () => {
  const forge = new GitHubForge(
    "/repo",
    config,
    async () => "",
    async (_, args = []) => {
      if (args[0] === "run") throw new Error("log not found");
      return JSON.stringify([{ ...open, ...failing }]);
    },
  );
  assert.deepEqual(await forge.poll({ branch: "b", sha: "", base: "" }), {
    state: "ci-failed",
    checks: ciFailed.checks.map(({ name, link }) => ({ name, link })),
    head: "abc",
  });
});

const deliverRows: {
  name: string;
  hold?: boolean;
  landing: "request" | "hold" | "push";
  requests: object[];
  push?: Error;
  auto?: Error;
  expected: object | "PushFailed";
  calls: string[];
}[] = [
  {
    name: "a per-job hold opens a request even when landing is push",
    landing: "push",
    hold: true,
    requests: [{ url: "old", state: "CLOSED" }],
    expected: { state: "waiting", url: "created" },
    calls: [
      "gh pr list --repo owner/repo --head branch --state all --json url,state",
      "git push origin abc:refs/heads/branch",
      "gh pr list --repo owner/repo --head branch --state all --json url,state",
      "gh pr create",
    ],
  },
  {
    name: "landing push pushes the sha to the base with no request",
    landing: "push",
    requests: [],
    expected: { state: "landed" },
    calls: ["git push origin abc:refs/heads/main"],
  },
  {
    name: "landing push finding the base moved asks for another host merge",
    landing: "push",
    requests: [],
    push: new Error("! [rejected] abc -> main (fetch first)"),
    expected: {
      state: "moved",
      reason:
        "Push of abc to main was rejected: ! [rejected] abc -> main (fetch first)",
    },
    calls: ["git push origin abc:refs/heads/main"],
  },
  {
    name: "landing push refused by the base carries the forge words",
    landing: "push",
    requests: [],
    push: new Error(
      "! [remote rejected] abc -> main (protected branch hook declined)",
    ),
    expected: {
      state: "refused",
      reason:
        "Push of abc to main was rejected: ! [remote rejected] abc -> main (protected branch hook declined)",
    },
    calls: ["git push origin abc:refs/heads/main"],
  },
  {
    name: "a rejected push is refused and nothing else happens",
    landing: "request",
    requests: [{ url: "pr", state: "OPEN" }],
    push: new Error("! [rejected] abc -> branch (non-fast-forward)"),
    expected: {
      state: "refused",
      reason:
        "Push of abc to branch was rejected: ! [rejected] abc -> branch (non-fast-forward)",
    },
    calls: ["git push origin abc:refs/heads/branch"],
  },
  {
    name: "a network error on push is not refused; it is thrown to retry",
    landing: "request",
    requests: [],
    push: new Error("connect ECONNREFUSED 127.0.0.1:443"),
    expected: "PushFailed",
    calls: ["git push origin abc:refs/heads/branch"],
  },
  {
    name: "a remote rejected push is refused",
    landing: "request",
    requests: [],
    push: new Error(
      "! [remote rejected] abc -> branch (protected branch hook declined)",
    ),
    expected: {
      state: "refused",
      reason:
        "Push of abc to branch was rejected: ! [remote rejected] abc -> branch (protected branch hook declined)",
    },
    calls: ["git push origin abc:refs/heads/branch"],
  },
  {
    name: "an SSH permission denial is refused",
    landing: "request",
    requests: [],
    push: new Error("ERROR: Permission to owner/repo.git denied to user."),
    expected: {
      state: "refused",
      reason:
        "Push of abc to branch was rejected: ERROR: Permission to owner/repo.git denied to user.",
    },
    calls: ["git push origin abc:refs/heads/branch"],
  },
  {
    name: "a GitLab push denial is refused",
    landing: "request",
    requests: [],
    push: new Error(
      "GitLab: You are not allowed to push code to this project.",
    ),
    expected: {
      state: "refused",
      reason:
        "Push of abc to branch was rejected: GitLab: You are not allowed to push code to this project.",
    },
    calls: ["git push origin abc:refs/heads/branch"],
  },
  {
    name: "an open request is reused and auto-merge enabled again",
    landing: "request",
    requests: [{ url: "pr", state: "OPEN" }],
    expected: { state: "waiting", url: "pr" },
    calls: [
      "git push origin abc:refs/heads/branch",
      "gh pr list --repo owner/repo --head branch --state all --json url,state",
      "gh api repos/owner/repo",
      "gh repo view owner/repo --json viewerDefaultMergeMethod",
      "gh pr merge pr --auto --merge --match-head-commit abc",
    ],
  },
  {
    name: "landing hold opens the request and waits without enabling",
    landing: "hold",
    requests: [{ url: "old", state: "CLOSED" }],
    expected: { state: "waiting", url: "created" },
    calls: [
      "git push origin abc:refs/heads/branch",
      "gh pr list --repo owner/repo --head branch --state all --json url,state",
      "gh pr create",
    ],
  },
  {
    name: "a network error enabling auto-merge is not refused; it is thrown to retry",
    landing: "request",
    requests: [{ url: "pr", state: "OPEN" }],
    auto: new Error("connect ECONNREFUSED 127.0.0.1:443"),
    expected: "PushFailed",
    calls: [
      "git push origin abc:refs/heads/branch",
      "gh pr list --repo owner/repo --head branch --state all --json url,state",
      "gh api repos/owner/repo",
      "gh repo view owner/repo --json viewerDefaultMergeMethod",
      "gh pr merge pr --auto --merge --match-head-commit abc",
    ],
  },
  {
    name: "a clean PR GitHub refuses auto-merge on is merged at once, still waiting",
    landing: "request",
    requests: [{ url: "pr", state: "OPEN" }],
    auto: new Error("Pull request is in clean status"),
    expected: { state: "waiting", url: "pr" },
    calls: [
      "git push origin abc:refs/heads/branch",
      "gh pr list --repo owner/repo --head branch --state all --json url,state",
      "gh api repos/owner/repo",
      "gh repo view owner/repo --json viewerDefaultMergeMethod",
      "gh pr merge pr --auto --merge --match-head-commit abc",
      "gh pr merge pr --merge --match-head-commit abc",
    ],
  },
];
for (const row of deliverRows)
  test(`GitHub deliver: ${row.name}`, async () => {
    const calls: string[] = [];
    const forge = new GitHubForge(
      "/repo",
      { ...config, landing: row.landing },
      async (_, args = []) => {
        calls.push(["git", ...args].join(" "));
        if (row.push) throw row.push;
        return "";
      },
      async (_, args = []) => {
        // pr create's temp body file differs each run.
        calls.push(
          ["gh", ...(args[1] === "create" ? args.slice(0, 2) : args)].join(" "),
        );
        if (args[1] === "list") return JSON.stringify(row.requests);
        if (args[1] === "create") return "created";
        if (args[0] === "api")
          return JSON.stringify({ allow_merge_commit: true });
        if (args[0] === "repo")
          return JSON.stringify({ viewerDefaultMergeMethod: "MERGE" });
        if (args.includes("--auto") && row.auto) throw row.auto;
        return "";
      },
    );
    const deliver = forge.deliver({
      hold: row.hold,
      branch: "branch",
      sha: "abc",
      base: "main",
      issue: 1,
      title: "t",
      body: "b",
    });
    if (row.expected === "PushFailed")
      await assert.rejects(deliver, PushFailed);
    else assert.deepEqual(await deliver, row.expected);
    assert.deepEqual(calls, row.calls);
  });

test("an interrupted push cannot open a request", async () => {
  let release!: () => void;
  let started!: () => void;
  const pushing = new Promise<void>((resolve) => {
    started = resolve;
  });
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const calls: string[] = [];
  const forge = new GitHubForge(
    "/repo",
    { ...config, landing: "request" },
    async () => {
      started();
      await blocked;
      return "";
    },
    async (_, args = []) => {
      calls.push(args.join(" "));
      return "[]";
    },
  );
  const controller = new AbortController();
  const delivery = forge.deliver({
    branch: "branch",
    sha: "abc",
    base: "main",
    issue: 1,
    title: "t",
    body: "b",
    signal: controller.signal,
  });
  await pushing;
  controller.abort();
  release();
  await assert.rejects(delivery);
  assert.deepEqual(calls, []);
});

test("request creation enables auto-merge when delivery is allowed to finish", async () => {
  let started!: () => void;
  let release!: () => void;
  const creating = new Promise<void>((resolve) => {
    started = resolve;
  });
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const calls: string[] = [];
  const forge = new GitHubForge(
    "/repo",
    { ...config, landing: "request" },
    async () => "",
    async (_, args = []) => {
      calls.push(args.join(" "));
      if (args[1] === "list") return "[]";
      if (args[1] === "create") {
        started();
        await blocked;
        return "created";
      }
      if (args[0] === "api")
        return JSON.stringify({ allow_merge_commit: true });
      if (args[0] === "repo")
        return JSON.stringify({ viewerDefaultMergeMethod: "MERGE" });
      return "";
    },
  );
  const controller = new AbortController();
  const delivery = forge.deliver({
    branch: "branch",
    sha: "abc",
    base: "main",
    issue: 1,
    title: "t",
    body: "b",
    signal: controller.signal,
  });
  await creating;
  release();
  assert.deepEqual(await delivery, { state: "waiting", url: "created" });
  assert.ok(calls.some((call) => call.includes("pr merge created --auto")));
});

test("fatal cancellation during request creation prevents auto-merge", async () => {
  let release!: () => void;
  let started!: () => void;
  const creating = new Promise<void>((resolve) => {
    started = resolve;
  });
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const calls: string[] = [];
  const forge = new GitHubForge(
    "/repo",
    { ...config, landing: "request" },
    async () => "",
    async (_, args = []) => {
      calls.push(args.join(" "));
      if (args[1] === "list") return "[]";
      if (args[1] === "create") {
        started();
        await blocked;
        return "created";
      }
      return JSON.stringify({
        allow_merge_commit: true,
        viewerDefaultMergeMethod: "MERGE",
      });
    },
  );
  const controller = new AbortController();
  const delivery = forge.deliver({
    branch: "branch",
    sha: "abc",
    base: "main",
    issue: 1,
    title: "t",
    body: "b",
    signal: controller.signal,
  });
  await creating;
  controller.abort();
  release();
  await assert.rejects(delivery);
  assert.equal(
    calls.some((call) => call.includes("pr merge")),
    false,
  );
});

test("an adult issue is never picked on any tracker, even with the issue label", async () => {
  const root = await mkdtemp(join(tmpdir(), "tracker-adult-"));
  try {
    const dir = join(root, ".sandcastle/specs/1-a/issues");
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "1-person.md"),
      "---\nlabels: [toddler, adult]\n---\n",
    );
    await writeFile(
      join(dir, "2-toddler.md"),
      "---\nlabels: [toddler]\n---\nBody",
    );
    const files = await new FilesTracker(root).issues();
    assert.deepEqual(
      files.filter((issue) => ready(issue, config)).map((i) => i.number),
      [2],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
  const github = await new GitHubForge(
    ".",
    config,
    async () => "",
    async () =>
      JSON.stringify([
        [
          {
            number: 1,
            title: "Person",
            labels: [{ name: config.issueLabel }, { name: "adult" }],
          },
          {
            number: 2,
            title: "Toddler",
            labels: [{ name: config.issueLabel }],
          },
        ],
      ]),
  ).tracker.issues();
  assert.deepEqual(
    github.filter((issue) => ready(issue, config)).map((i) => i.number),
    [2],
  );
  const gitlabConfig = {
    ...config,
    forge: "gitlab",
    repository: "group/project",
  } as Config;
  const gitlab = await new GitLabForge(
    ".",
    gitlabConfig,
    async () => "",
    async () =>
      JSON.stringify([
        {
          iid: 1,
          title: "Person",
          description: "",
          labels: [config.issueLabel, "adult"],
        },
        {
          iid: 2,
          title: "Toddler",
          description: "",
          labels: [config.issueLabel],
        },
      ]),
  ).tracker.issues();
  assert.deepEqual(
    gitlab.filter((issue) => ready(issue, gitlabConfig)).map((i) => i.number),
    [2],
  );
});
