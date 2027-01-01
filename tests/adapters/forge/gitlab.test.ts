import { test } from "node:test";
import assert from "node:assert/strict";
import { PushFailed } from "../../../src/adapters/forge/index.ts";
import { GitLabForge } from "../../../src/adapters/forge/gitlab.ts";
import { FilesTracker } from "../../../src/adapters/tracker/index.ts";
import { defaults, type Config } from "../../../src/domain/config/index.ts";
import {
  createRun,
  type Job,
} from "../../../src/orchestration/runner/index.ts";
import type { Quotas } from "../../../src/domain/quota/index.ts";
import { captureConsole, withConsole } from "../../capture-console.ts";
import { JobStore } from "../../../src/domain/jobs/index.ts";
import { isolatedIssues } from "../../runner-fixture.ts";

const config = {
  ...defaults,
  landing: "hold",
  forge: "gitlab",
  repository: "group/sub/project",
  issueLabel: "workflow::ready",
  verify: "",
} as Config;

test("GitLab: a closed request still counts for hasRequest, and requests are merge requests", async () => {
  const forge = new GitLabForge(
    ".",
    config,
    async () => "",
    async (_, args = []) =>
      JSON.stringify(
        args[1].includes("source_branch=closed") ? [{ state: "closed" }] : [],
      ),
  );
  assert.equal(forge.request.name, "merge request");
  assert.equal(await forge.hasRequest("closed"), true);
  assert.equal(await forge.hasRequest("fresh"), false);
});

test("GitLab reads spec references and reports duplicate lines only when reading", async () => {
  let duplicate = false;
  const tracker = new GitLabForge(
    ".",
    config,
    async () => "",
    async (_, args = []) => {
      if (args[1].endsWith("/issues/12"))
        return JSON.stringify({ iid: 12, title: "Spec", description: "Text" });
      return JSON.stringify([
        {
          iid: 3,
          title: "Child",
          description: duplicate ? "Spec: #12\nSpec: #99" : "Spec: #12",
          state: "opened",
          labels: [config.issueLabel],
        },
        {
          iid: 4,
          title: "Closed",
          description: "Spec: #12",
          state: "closed",
          labels: [],
        },
        {
          iid: 5,
          title: "Other",
          description: "Spec: #99",
          state: "opened",
          labels: [],
        },
      ]);
    },
  ).tracker;
  assert.deepEqual(await tracker.spec(12), {
    id: 12,
    title: "Spec",
    body: "Text",
    issues: [
      { number: 3, title: "Child", state: "open" },
      { number: 4, title: "Closed", state: "closed" },
    ],
  });
  duplicate = true;
  assert.equal((await tracker.issues()).length, 1);
  await assert.rejects(tracker.spec(12), /#3.*[Dd]uplicate|[Dd]uplicate.*#3/);
});

test("GitLab doctor requires Developer access and checks the issue label", async () => {
  let project: any = {
    path_with_namespace: "group/sub/project",
    default_branch: "main",
    permissions: {
      project_access: { access_level: 20 },
      group_access: { access_level: 30 },
    },
  };
  const calls: string[] = [];
  const forge = new GitLabForge(
    ".",
    config,
    async () => "",
    async (_, args = []) => {
      calls.push(args[1]);
      if (args[1].includes("/labels?"))
        return JSON.stringify([{ name: "workflow::ready" }]);
      if (!project) throw new Error("glab: access denied");
      return JSON.stringify(project);
    },
  );
  const checks = forge.doctorChecks({ ...config, landing: "request" });
  assert.match(await checks[0][1](), /group\/sub\/project.*main/);
  assert.equal(await checks[1][1](), "workflow::ready");
  assert.deepEqual(calls, [
    "projects/group%2Fsub%2Fproject",
    "projects/group%2Fsub%2Fproject/labels?per_page=100",
  ]);
  assert.equal(forge.doctorChecks({ ...config, issues: "files" }).length, 1);
  project.permissions.group_access.access_level = 20;
  await assert.rejects(checks[0][1](), /Developer/);
  project = null;
  await assert.rejects(checks[0][1](), /glab: access denied/);
});

test("GitLab doctor refuses a merge method the project does not allow for requests", async () => {
  for (const [option, method, ok] of [
    ["never", "squash", false],
    ["always", "merge", false],
    ["always", "squash", true],
    ["default_off", "squash", true],
    ["never", "merge", true],
  ] as const) {
    const forge = new GitLabForge(
      ".",
      config,
      async () => "",
      async () =>
        JSON.stringify({
          path_with_namespace: "g/p",
          default_branch: "main",
          squash_option: option,
          permissions: { project_access: { access_level: 30 } },
        }),
    );
    const check = forge.doctorChecks({
      ...config,
      landing: "request",
      mergeMethod: method,
    })[0][1]();
    if (ok) await check;
    else await assert.rejects(check, new RegExp(method));
  }
});

test("GitLab doctor fails on open spec children missing the issue label", async () => {
  const issue = (iid: number, labels: string[], description = "") => ({
    iid,
    labels,
    description,
  });
  const states: Record<string, string> = {
    1: "opened",
    2: "opened",
    9: "closed",
  };
  let pages: unknown[][] | Error = [];
  const gets: string[] = [];
  const forge = new GitLabForge(
    ".",
    config,
    async () => "",
    async (_, args = []) => {
      if (pages instanceof Error) throw pages;
      if (args.includes("--paginate"))
        return pages.map((page) => JSON.stringify(page)).join("\n");
      gets.push(args[1]);
      return JSON.stringify({ state: states[args[1].split("/").pop()!] });
    },
  );
  const [name, check] = forge.doctorChecks(config)[2];
  assert.equal(name, "Spec children");
  pages = [
    [
      issue(2, [], "Spec: #1"), // nested: its spec is a child of #1
      issue(3, [], "Text\nSpec: #2"),
      issue(4, ["workflow::ready"], "Spec: #1"),
      issue(5, [], "Spec: #9"), // closed spec
      issue(6, [], "No spec"),
      issue(7, ["adult"], "Spec: #1"),
    ],
    [issue(8, ["on-hold"], "Spec: #2"), issue(10, [], "Spec: #1")],
  ];
  await assert.rejects(check(), {
    message: "3 missing workflow::ready: #2, #3, #10",
  });
  assert.deepEqual(gets.sort(), [
    "projects/group%2Fsub%2Fproject/issues/1",
    "projects/group%2Fsub%2Fproject/issues/2",
    "projects/group%2Fsub%2Fproject/issues/9",
  ]);
  pages = [
    Array.from({ length: 11 }, (_, index) => issue(20 + index, [], "Spec: #1")),
  ];
  await assert.rejects(check(), {
    message:
      "11 missing workflow::ready: #20, #21, #22, #23, #24, #25, #26, #27, #28, #29 (+1 more)",
  });
  pages = [
    [issue(4, ["workflow::ready"], "Spec: #1"), issue(5, [], "Spec: #9")],
  ];
  assert.equal(await check(), "1 open, all labelled workflow::ready");
  pages = new Error("glab: 401 Unauthorized");
  await assert.rejects(check(), /401 Unauthorized/);
});

test("GitLab tracker lists iids and checks native and body blockers", async () => {
  const calls: string[] = [];
  const glab = async (_: string, args: string[] = []) => {
    const path = args.find((a) => a.startsWith("projects/"))!;
    calls.push(path);
    if (path.includes("/links"))
      return JSON.stringify([
        { link_type: "is_blocked_by", state: "closed" },
        { link_type: "relates_to", state: "opened" },
      ]);
    if (path.endsWith("/issues/12")) return JSON.stringify({ state: "closed" });
    if (path.endsWith("/issues/15")) return JSON.stringify({ state: "opened" });
    if (path.includes("/notes")) return JSON.stringify([{ body: "note" }]);
    return JSON.stringify([
      {
        iid: 2,
        title: "Two",
        description: "Blocked by: #12\nblocked BY: #15",
        labels: ["workflow::ready"],
      },
      {
        iid: 8,
        title: "Other",
        description: "",
        labels: ["workflow::ready-later"],
      },
    ]);
  };
  const tracker = new GitLabForge(".", config, async () => "", glab).tracker;
  const issues = await tracker.issues();
  assert.equal(issues.length, 1);
  const [issue] = issues;
  assert.equal(issue.number, 2);
  assert.deepEqual(issue.labels, ["workflow::ready"]);
  assert.equal(await tracker.blocked(issue), true);
  assert.equal(
    await tracker.blocked({ ...issue, body: "Blocked by: #12, #15" }),
    true,
  );
  assert.equal(
    await tracker.blocked({ ...issue, body: "Mention Blocked by: #15" }),
    false,
  );
  assert.deepEqual(await tracker.comments(issue), ["note"]);
  assert.ok(
    calls[0].includes(
      "projects/group%2Fsub%2Fproject/issues?state=opened&labels=workflow%3A%3Aready",
    ),
  );
});

test("publishing GitLab merge requests uses the tracker reference in the generated body", async () => {
  for (const issues of ["forge", "files"] as const) {
    let description = "";
    const git = async (_: string, args: string[] = []) =>
      args[0] === "rev-parse" ? "reviewed" : "";
    const forge = new GitLabForge(".", config, git, async (_, args = []) => {
      if (args.includes("POST")) {
        description = args
          .find((arg) => arg.startsWith("description="))!
          .slice("description=".length);
        return JSON.stringify({ web_url: "created" });
      }
      return "[]";
    });
    const job = {
      number: 3,
      branch: "feature",
      baseBranch: "main",
      reviewedSha: "reviewed",
      reviewer: "codex",
      report: { summary: "Done", validation: "Tests passed" },
      status: "approved",
    } as Job;
    const runner = createRun({
      project: { root: ".", config: { ...config, issues }, git },
      store: new JobStore(
        { repository: config.repository, jobs: { 3: job } },
        () => {},
      ),
      remote: {
        forge,
        tracker:
          issues === "forge" ? forge.tracker : new FilesTracker(".", git),
      },
      agents: { quotas: {} as Quotas },
    });
    assert.equal(
      await isolatedIssues(runner).land({
        number: 3,
        title: "Example",
        labels: [],
        body: "",
      }),
      "approved",
    );
    assert.equal(job.pr, "created");
    assert.match(description, /review → merge request/);
    if (issues === "forge") assert.match(description, /Closes #3/);
    else assert.doesNotMatch(description, /Closes #\d+/);
  }
});

test("GitLab delivery enables auto-merge, lands once merged, and is refused when auto-merge is", async () => {
  for (const refused of [false, true]) {
    const calls: string[][] = [];
    const url = "https://gitlab.example/group/sub/project/-/merge_requests/42";
    const git = async (_: string, args: string[] = []) =>
      args[0] === "rev-parse" ? "reviewed" : "";
    let requests = "[]";
    const forge = new GitLabForge(
      ".",
      { ...config, landing: "request" },
      git,
      async (_, args = []) => {
        calls.push(args);
        if (args.includes("POST")) return JSON.stringify({ web_url: url });
        if (args.includes("PUT")) {
          if (refused) throw new Error("HTTP 403: merge refused");
          requests = JSON.stringify([{ state: "merged", web_url: url }]);
          return "{}";
        }
        return requests;
      },
    );
    const job = {
      number: 3,
      branch: "feature",
      baseBranch: "main",
      reviewedSha: "reviewed",
      reviewer: "codex",
      report: { summary: "Done", validation: "Tests passed" },
      status: "approved",
    } as Job;
    const runner = createRun({
      project: {
        root: ".",
        config: { ...config, landing: "request" },
        git,
        clock: { now: () => Date.now(), wait: async () => {} },
      },
      store: new JobStore(
        { repository: config.repository, jobs: { 3: job } },
        () => {},
      ),
      remote: { forge, tracker: forge.tracker },
      agents: { quotas: {} as Quotas },
    });
    const { result } = await withConsole("error", () =>
      isolatedIssues(runner).land({
        number: 3,
        title: "Example",
        labels: [],
        body: "",
      }),
    );
    assert.equal(result, refused ? "attention" : "landed");
    if (refused) {
      assert.equal(job.attention?.reason, "refused");
      assert.match(
        job.attention!.detail,
        /Could not enable auto-merge on .*merge_requests\/42: HTTP 403: merge refused/,
      );
    } else assert.equal(job.status, "landed");
    assert.ok(
      calls.some(
        (args) =>
          args.join(" ") ===
          "api projects/group%2Fsub%2Fproject/merge_requests/42/merge --method PUT --field auto_merge=true --raw-field sha=reviewed",
      ),
    );
  }
});

test("GitLab blockers fail closed and log unresolvable lines", async () => {
  let native = false;
  const tracker = new GitLabForge(
    ".",
    config,
    async () => "",
    async (_, args = []) => {
      if (args[1].includes("/links"))
        return JSON.stringify(
          native ? [{ link_type: "is_blocked_by", state: "opened" }] : [],
        );
      throw new Error("not found");
    },
  ).tracker;
  const issue = { number: 3, title: "", labels: [], body: "" };
  native = true;
  assert.equal(await tracker.blocked(issue), true);
  native = false;
  const { lines: messages, restore } = captureConsole("error");
  try {
    assert.equal(
      await tracker.blocked({ ...issue, body: "Blocked by: #99" }),
      true,
    );
    assert.equal(
      await tracker.blocked({ ...issue, body: "Blocked by: group/other#4" }),
      true,
    );
    assert.equal(messages.length, 2);
    assert.match(messages.join("\n"), /#99.*group\/other#4/s);
  } finally {
    restore();
  }
});

test("a GitLab blocker lookup that fails for any reason but not-found is an error, not a blocked result", async () => {
  const tracker = new GitLabForge(
    ".",
    config,
    async () => "",
    async (_, args = []) => {
      if (args[1].includes("/links")) return "[]";
      throw Object.assign(new Error("glab api failed"), {
        stderr: "HTTP 429: too many requests",
      });
    },
  ).tracker;
  await assert.rejects(
    tracker.blocked({
      number: 3,
      title: "",
      labels: [],
      body: "Blocked by: #99",
    }),
    /glab api failed/,
  );
});

test("GitLab fetches, finds and opens merge requests", async () => {
  let requests = [
    { state: "closed", web_url: "closed" },
    { state: "merged", web_url: "merged" },
  ];
  const calls: string[][] = [];
  const forge = new GitLabForge(
    ".",
    config,
    async (_, args = []) => {
      calls.push(["git", ...args]);
      return "";
    },
    async (_, args = []) => {
      calls.push(["glab", ...args]);
      if (args.includes("POST")) return JSON.stringify({ web_url: "created" });
      if (args[1].includes("merge_requests?")) return JSON.stringify(requests);
      return JSON.stringify({ default_branch: "main" });
    },
  );
  assert.deepEqual(await forge.base(), { branch: "main", ref: "origin/main" });
  assert.deepEqual(await forge.findRequest("feature/a"), {
    url: "merged",
    open: false,
  });
  requests = [{ state: "opened", web_url: "opened" }];
  assert.deepEqual(await forge.findRequest("feature/a"), {
    url: "opened",
    open: true,
  });
  requests = [{ state: "closed", web_url: "closed" }];
  assert.equal(await forge.findRequest("feature/a"), undefined);
  assert.equal(
    await forge.openRequest({
      branch: "feature/a",
      sha: "abc",
      base: "main",
      title: "Title",
      body: "Closes #3",
    }),
    "created",
  );
  assert.ok(calls.some((call) => call.includes("description=Closes #3")));
  assert.ok(
    calls.some(
      (call) =>
        call.includes("source_branch=feature%2Fa&per_page=100") ||
        call.some((arg) => arg.includes("source_branch=feature%2Fa")),
    ),
  );
  // deliver pushes first; opening a request never pushes.
  assert.ok(!calls.some((call) => call.includes("push")));
});

// One raw merge request per poll state, plus the precedence overlaps; matches GitHub's rows.
const project = "projects/group%2Fsub%2Fproject";
const listCall = `api ${project}/merge_requests?source_branch=branch&per_page=100 --paginate --output ndjson`;
const open = {
  iid: 42,
  web_url: "mr",
  state: "opened",
  sha: "abc",
  detailed_merge_status: "ci_still_running",
  has_conflicts: false,
  merge_when_pipeline_succeeds: true,
  head_pipeline: { id: 7, status: "running", web_url: "pipeline" },
};
const failing = {
  head_pipeline: { id: 7, status: "failed", web_url: "pipeline" },
};
const jobs = [
  { id: 1, name: "test", allow_failure: false, web_url: "job/1" },
  { id: 2, name: "flaky", allow_failure: true, web_url: "job/2" },
];
// A job trace: section markers and colour, cut by logTail.
const trace =
  "section_start:1:step_script\r\x1b[0K\x1b[31mnot ok 1 - adds\x1b[0m\n";
const ciFailed = {
  state: "ci-failed",
  checks: [{ name: "test", link: "job/1", tail: "not ok 1 - adds" }],
};
const pollRows: [string, object[], object][] = [
  ["no request", [], { state: "none" }],
  ["merged", [{ iid: 1, web_url: "mr", state: "merged" }], { state: "landed" }],
  [
    "merged beside a closed one",
    [
      { iid: 1, web_url: "old", state: "closed" },
      { iid: 2, web_url: "mr", state: "merged" },
    ],
    { state: "landed" },
  ],
  ["closed", [{ ...open, state: "closed" }], { state: "closed" }],
  [
    "closed + conflict",
    [{ ...open, state: "closed", detailed_merge_status: "conflict" }],
    { state: "closed" },
  ],
  [
    "not approved",
    [{ ...open, detailed_merge_status: "not_approved" }],
    { state: "review-required" },
  ],
  [
    "changes requested",
    [{ ...open, detailed_merge_status: "requested_changes" }],
    { state: "review-required" },
  ],
  [
    "review required + ci-failed",
    [{ ...open, detailed_merge_status: "not_approved", ...failing }],
    { state: "review-required" },
  ],
  [
    "conflict",
    [{ ...open, detailed_merge_status: "conflict", has_conflicts: true }],
    { state: "conflict" },
  ],
  [
    "conflict + ci-failed",
    [{ ...open, detailed_merge_status: "conflict", ...failing }],
    { state: "conflict" },
  ],
  [
    "need_rebase",
    [{ ...open, detailed_merge_status: "need_rebase" }],
    { state: "behind" },
  ],
  [
    "need_rebase + ci-failed",
    [{ ...open, detailed_merge_status: "need_rebase", ...failing }],
    { state: "behind" },
  ],
  [
    "ci-failed drops allow_failure jobs",
    [{ ...open, detailed_merge_status: "ci_must_pass", ...failing }],
    ciFailed,
  ],
  [
    "ci-failed with auto-merge off",
    [{ ...open, ...failing, merge_when_pipeline_succeeds: false }],
    ciFailed,
  ],
  [
    "auto-merge off",
    [
      {
        ...open,
        detailed_merge_status: "mergeable",
        merge_when_pipeline_succeeds: false,
        head_pipeline: { id: 7, status: "success" },
      },
    ],
    { state: "auto-merge-off" },
  ],
  ["CI pending", [open], { state: "waiting" }],
  [
    "mergeability still being checked",
    [
      {
        ...open,
        detailed_merge_status: "checking",
        merge_when_pipeline_succeeds: false,
        ...failing,
      },
    ],
    { state: "waiting" },
  ],
  [
    "locked while GitLab merges it",
    [{ ...open, state: "locked" }],
    { state: "waiting" },
  ],
  [
    "a canceled pipeline is ci-failed, not waiting forever",
    [
      {
        ...open,
        head_pipeline: { id: 7, status: "canceled", web_url: "pipeline" },
      },
    ],
    ciFailed,
  ],
  [
    "another head is reported, not judged",
    [{ ...open, sha: "foreign", ...failing }],
    ciFailed,
  ],
];
for (const [name, requests, expected] of pollRows)
  test(`GitLab poll: ${name}`, async () => {
    const calls: string[] = [];
    const forge = new GitLabForge(
      "/repo",
      config,
      async () => "",
      async (_, args = []) => {
        calls.push(args.join(" "));
        if (args[1].endsWith("/trace")) return trace;
        if (args[1].includes("/jobs?")) return JSON.stringify(jobs);
        if (args[1].endsWith("/merge_requests/42"))
          return JSON.stringify(requests[0]);
        return JSON.stringify(requests);
      },
    );
    const { head, ...polled } = await forge.poll({
      branch: "branch",
      sha: "abc",
      base: "main",
    });
    assert.deepEqual(polled, expected);
    const reported = requests as { state: string; sha?: string }[];
    const opened = !reported.some((item) => item.state === "merged")
      ? reported.find((item) => item.state === "opened")
      : undefined;
    // An open request reports its head; landing decides whether it is toddler's.
    assert.equal(head, opened?.sha);
    // The open request is read again for its pipeline; jobs and traces only on ci-failed.
    assert.deepEqual(calls, [
      listCall,
      ...(opened ? [`api ${project}/merge_requests/42`] : []),
      ...(expected === ciFailed
        ? [
            `api ${project}/pipelines/7/jobs?scope[]=failed&per_page=100 --paginate --output ndjson`,
            `api ${project}/jobs/1/trace`,
          ]
        : []),
    ]);
  });

test("GitLab poll: a long trace is cut to its tail, a missing one keeps name and link", async () => {
  const long = Array.from({ length: 500 }, (_, i) => `line ${i}`).join("\n");
  for (const log of [long, undefined]) {
    const forge = new GitLabForge(
      "/repo",
      config,
      async () => "",
      async (_, args = []) => {
        if (args[1].endsWith("/trace")) {
          if (log === undefined) throw new Error("404 Not Found");
          return log;
        }
        if (args[1].includes("/jobs?")) return JSON.stringify(jobs);
        if (args[1].endsWith("/merge_requests/42"))
          return JSON.stringify({ ...open, ...failing });
        return JSON.stringify([open]);
      },
    );
    const polled = await forge.poll({
      branch: "branch",
      sha: "abc",
      base: "main",
    });
    assert.equal(polled.state, "ci-failed");
    const [check] = (
      polled as { checks: { name: string; link: string; tail?: string }[] }
    ).checks;
    if (log === undefined)
      assert.deepEqual(check, { name: "test", link: "job/1" });
    else {
      assert.match(check.tail!, /^\[… 300 earlier lines cut\]\nline 300\n/);
      assert.match(check.tail!, /line 499$/);
    }
  }
});

test("GitLab poll: external CI gives name and link, an unnamed failure the pipeline", async () => {
  for (const statuses of [
    [
      {
        name: "ci/external",
        status: "failed",
        allow_failure: false,
        target_url: "https://ci.example/9",
      },
      {
        name: "ci/optional",
        status: "failed",
        allow_failure: true,
        target_url: "x",
      },
      { name: "ci/ok", status: "success", target_url: "y" },
    ],
    [],
  ]) {
    const calls: string[] = [];
    const forge = new GitLabForge(
      "/repo",
      config,
      async () => "",
      async (_, args = []) => {
        calls.push(args[1]);
        if (args[1].includes("/jobs?")) return "[]";
        if (args[1].includes("/statuses?")) return JSON.stringify(statuses);
        if (args[1].endsWith("/merge_requests/42"))
          return JSON.stringify({ ...open, ...failing });
        return JSON.stringify([open]);
      },
    );
    assert.deepEqual(
      await forge.poll({ branch: "branch", sha: "abc", base: "main" }),
      {
        state: "ci-failed",
        checks: statuses.length
          ? [{ name: "ci/external", link: "https://ci.example/9" }]
          : [{ name: "pipeline", link: "pipeline" }],
        head: "abc",
      },
    );
    assert.ok(
      calls.includes(
        `${project}/repository/commits/abc/statuses?pipeline_id=7&per_page=100`,
      ),
    );
  }
});

const merge = (sha: string) =>
  `glab api ${project}/merge_requests/42/merge --method PUT --field auto_merge=true --raw-field sha=${sha}`;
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
    requests: [{ iid: 1, web_url: "old", state: "closed" }],
    expected: { state: "waiting", url: "mr/-/merge_requests/42" },
    calls: [
      `glab ${listCall}`,
      "git push origin abc:refs/heads/branch",
      `glab ${listCall}`,
      `glab api ${project}/merge_requests --method POST`,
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
    requests: [{ iid: 42, web_url: "mr/-/merge_requests/42", state: "opened" }],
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
    name: "an open request is reused and auto-merge enabled again on the pushed SHA",
    landing: "request",
    requests: [{ iid: 42, web_url: "mr/-/merge_requests/42", state: "opened" }],
    expected: { state: "waiting", url: "mr/-/merge_requests/42" },
    calls: [
      "git push origin abc:refs/heads/branch",
      `glab ${listCall}`,
      merge("abc"),
    ],
  },
  {
    name: "landing hold opens the request and waits without enabling",
    landing: "hold",
    requests: [{ iid: 1, web_url: "old", state: "closed" }],
    expected: { state: "waiting", url: "mr/-/merge_requests/42" },
    calls: [
      "git push origin abc:refs/heads/branch",
      `glab ${listCall}`,
      `glab api ${project}/merge_requests --method POST`,
    ],
  },
  {
    name: "a rebase-only project refusing the merge commit is refused",
    landing: "request",
    requests: [{ iid: 42, web_url: "mr/-/merge_requests/42", state: "opened" }],
    auto: new Error("HTTP 406: Branch cannot be merged"),
    expected: {
      state: "refused",
      reason:
        "Could not enable auto-merge on mr/-/merge_requests/42: HTTP 406: Branch cannot be merged",
    },
    calls: [
      "git push origin abc:refs/heads/branch",
      `glab ${listCall}`,
      merge("abc"),
    ],
  },
];
for (const row of deliverRows)
  test(`GitLab deliver: ${row.name}`, async () => {
    const calls: string[] = [];
    const forge = new GitLabForge(
      "/repo",
      { ...config, landing: row.landing },
      async (_, args = []) => {
        calls.push(["git", ...args].join(" "));
        if (row.push) throw row.push;
        return "";
      },
      async (_, args = []) => {
        // The POST's fields carry the title and body.
        calls.push(
          ["glab", ...(args.includes("POST") ? args.slice(0, 4) : args)].join(
            " ",
          ),
        );
        if (args.includes("POST"))
          return JSON.stringify({ web_url: "mr/-/merge_requests/42" });
        if (args.includes("PUT")) {
          if (row.auto) throw row.auto;
          return "{}";
        }
        return JSON.stringify(row.requests);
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

test("GitLab deliver re-enables auto-merge after every push, each time on the SHA just pushed", async () => {
  const calls: string[] = [];
  const forge = new GitLabForge(
    "/repo",
    { ...config, landing: "request" },
    async (_, args = []) => {
      calls.push(["git", ...args].join(" "));
      return "";
    },
    async (_, args = []) => {
      calls.push(["glab", ...args].join(" "));
      return args.includes("PUT")
        ? "{}"
        : JSON.stringify([
            { iid: 42, web_url: "mr/-/merge_requests/42", state: "opened" },
          ]);
    },
  );
  for (const sha of ["abc", "def"])
    await forge.deliver({
      branch: "branch",
      sha,
      base: "main",
      issue: 1,
      title: "t",
      body: "b",
    });
  assert.deepEqual(
    calls.filter((call) => call.includes("push") || call.includes("PUT")),
    [
      "git push origin abc:refs/heads/branch",
      merge("abc"),
      "git push origin def:refs/heads/branch",
      merge("def"),
    ],
  );
});
