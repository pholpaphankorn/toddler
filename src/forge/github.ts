// Owns the GitHub forge: requests, delivery and polling CI; leaves the shared forge types and other forges to other files.
import { byPriority, priorityOf } from "../issues/index.ts";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { command, type Command } from "../process.ts";
import { type Config } from "../config/index.ts";
import { logTails } from "../logtail.ts";
import {
  type AdultHistory,
  type PlanChange,
  checkChanges,
  isPriorityLabel,
  priorityLabel,
  type Tracker,
} from "../tracker/index.ts";
import type { Delivery, Forge, Polled } from "./index.ts";
import { validatePushRemote } from "./push-remote.ts";
import { fetchBase } from "./fetch.ts";
import { deliverRequest } from "./request.ts";
import { deliverPush, pollPush } from "./push.ts";
import {
  closeWontfixFollowUps,
  createFindingIssue,
  type FindingIo,
} from "../tracker/index.ts";
import { readKey } from "../findings/index.ts";
import { setupLabels, specChildren, toddlerLabels } from "./labels.ts";
const githubMethods = {
  merge: { allow: "allow_merge_commit", flag: "--merge" },
  squash: { allow: "allow_squash_merge", flag: "--squash" },
  rebase: { allow: "allow_rebase_merge", flag: "--rebase" },
} as const;
interface GitHubRequest {
  url: string;
  state: "OPEN" | "MERGED" | "CLOSED";
  headRefOid?: string;
  mergeable?: "MERGEABLE" | "CONFLICTING" | "UNKNOWN" | null;
  mergeStateStatus?: string | null;
  reviewDecision?: string | null;
  autoMergeRequest?: object | null;
  statusCheckRollup?: {
    __typename?: string;
    name?: string;
    context?: string;
    status?: string;
    conclusion?: string | null;
    state?: string;
    detailsUrl?: string;
    targetUrl?: string;
  }[];
}
export class GitHubForge implements Forge {
  tracker: Tracker;
  request = { name: "pull request" };
  setupLabels() {
    return setupLabels(
      this.config,
      (args) => this.gh(args),
      `repos/${this.config.repository}/labels`,
      "ededed",
      async () => {
        const output = await this.gh([
          "api",
          `repos/${this.config.repository}/labels?per_page=100`,
          "--paginate",
          "--jq",
          ".[] | @json",
        ]);
        return output
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line).name);
      },
      true,
    );
  }
  signIn(step: (cli: string, status: string[], login: string[]) => void) {
    step(
      "gh",
      ["auth", "status", "--hostname", "github.com"],
      ["auth", "login", "--hostname", "github.com"],
    );
  }
  validatePushRemote(run: Command) {
    return validatePushRemote(
      run,
      this.config.remote,
      this.config.repository,
      "github",
    );
  }
  async hasRequest(branch: string): Promise<boolean> {
    const requests: unknown[] = JSON.parse(
      await this.gh([
        "pr",
        "list",
        "--repo",
        this.config.repository,
        "--head",
        branch,
        "--state",
        "all",
        "--json",
        "state",
      ]),
    );
    return requests.length > 0;
  }
  async openRequests() {
    const requests: {
      headRefName: string;
      url: string;
      headRefOid: string;
      baseRefName: string;
    }[] = JSON.parse(
      await this.gh([
        "pr",
        "list",
        "--repo",
        this.config.repository,
        "--state",
        "open",
        "--limit",
        "1000",
        "--json",
        "headRefName,url,headRefOid,baseRefName",
      ]),
    );
    return requests.map((item) => ({
      branch: item.headRefName,
      url: item.url,
      head: item.headRefOid,
      base: item.baseRefName,
    }));
  }
  private gh(args: string[]) {
    return this.ghCommand("gh", args, { cwd: this.root });
  }
  private git(args: string[]) {
    return this.gitCommand("git", args, { cwd: this.root });
  }
  private root: string;
  private config: Config;
  private gitCommand: Command;
  private ghCommand: Command;
  constructor(
    root: string,
    config: Config,
    gitCommand: Command = command,
    ghCommand: Command = command,
  ) {
    this.root = root;
    this.config = config;
    this.gitCommand = gitCommand;
    this.ghCommand = ghCommand;
    const gh = (args: string[]) => this.gh(args);
    const findingIo: FindingIo = {
      existing: async (foundBy) =>
        (
          JSON.parse(
            await gh([
              "api",
              "--paginate",
              "--slurp",
              `repos/${config.repository}/issues?state=all${foundBy ? `&labels=${encodeURIComponent(foundBy)}` : ""}&per_page=100`,
            ]),
          ).flat() as {
            number: number;
            body: string | null;
            state?: string;
            state_reason?: string | null;
            labels?: { name: string }[];
            pull_request?: unknown;
          }[]
        )
          .filter((item) => !item.pull_request)
          .map((item) => ({
            number: item.number,
            body: item.body,
            open: item.state !== "closed",
            wontfix:
              item.state_reason === "not_planned" ||
              (item.labels ?? []).some((l) => l.name === "wontfix"),
          })),
      create: async ({ title, body, labels }) =>
        JSON.parse(
          await gh([
            "api",
            "--method",
            "POST",
            `repos/${config.repository}/issues`,
            "-f",
            `title=${title}`,
            "-f",
            `body=${body}`,
            ...labels.flatMap((name) => ["-f", `labels[]=${name}`]),
          ]),
        ).number,
      // GitHub's native blocked-by edge, as spec 3 blocks an issue.
      block: async (follower, blocker) => {
        const have = JSON.parse(
          await gh([
            "api",
            `repos/${config.repository}/issues/${follower}/dependencies/blocked_by?per_page=100`,
          ]),
        ) as { number: number }[];
        if (have.flat().some((item) => item.number === blocker)) return;
        const id = JSON.parse(
          await gh(["api", `repos/${config.repository}/issues/${blocker}`]),
        ).id;
        await gh([
          "api",
          "--method",
          "POST",
          `repos/${config.repository}/issues/${follower}/dependencies/blocked_by`,
          "-F",
          `issue_id=${id}`,
        ]);
      },
      close: async (number) => {
        await gh([
          "api",
          "--method",
          "PATCH",
          `repos/${config.repository}/issues/${number}`,
          "-f",
          "state=closed",
          "-f",
          "state_reason=not_planned",
        ]);
      },
    };
    const repo = `repos/${config.repository}`;
    // Priority is a `priority:<n>` label and blockers are native edges; nothing else on an issue is touched.
    // Every issue is fetched and the set checked before the first write.
    const applyChanges = async (changes: PlanChange[]) => {
      const fetched = new Map<number, any>();
      const nums = new Set(
        changes.flatMap((c) => [c.issue, ...(c.dependencies ?? [])]),
      );
      for (const n of nums) {
        try {
          fetched.set(n, JSON.parse(await gh(["api", `${repo}/issues/${n}`])));
        } catch {
          // Unknown to the tracker: checkChanges rejects it.
        }
      }
      checkChanges(changes, (n) => {
        const item = fetched.get(n);
        if (!item || item.pull_request) return false;
        return !changes.some((c) => c.issue === n) || item.state === "open";
      });
      const edges = new Map<number, { number: number; id: number }[]>();
      for (const c of changes)
        if (c.dependencies)
          edges.set(
            c.issue,
            JSON.parse(
              await gh([
                "api",
                "--paginate",
                "--slurp",
                `${repo}/issues/${c.issue}/dependencies/blocked_by?per_page=100`,
              ]),
            ).flat(),
          );
      for (const c of changes) {
        if (c.priority !== undefined) {
          const labels: string[] = fetched
            .get(c.issue)
            .labels.map((l: { name: string }) => l.name);
          for (const name of labels.filter(isPriorityLabel))
            await gh([
              "api",
              "--method",
              "DELETE",
              `${repo}/issues/${c.issue}/labels/${encodeURIComponent(name)}`,
            ]);
          await gh([
            "api",
            "--method",
            "POST",
            `${repo}/issues/${c.issue}/labels`,
            "-f",
            `labels[]=${priorityLabel(c.priority)}`,
          ]);
        }
        if (c.dependencies) {
          const want = new Set(c.dependencies);
          const have = edges.get(c.issue)!;
          for (const edge of have.filter((e) => !want.has(e.number)))
            await gh([
              "api",
              "--method",
              "DELETE",
              `${repo}/issues/${c.issue}/dependencies/blocked_by/${edge.id}`,
            ]);
          for (const d of want)
            if (!have.some((e) => e.number === d))
              await gh([
                "api",
                "--method",
                "POST",
                `${repo}/issues/${c.issue}/dependencies/blocked_by`,
                "-F",
                `issue_id=${fetched.get(d).id}`,
              ]);
        }
      }
    };
    this.tracker = {
      writePlan: async (changes: PlanChange[]) => {
        await applyChanges(changes);
        return "applied" as const;
      },
      readFrom: async () => undefined,
      drafts: async () => [],
      discardFinding: async () => undefined,
      markFindingPending: async () => undefined,
      issues: async () => {
        const items: {
          number: number;
          title: string;
          body: string | null;
          labels: { name: string }[];
          assignees?: { login: string }[];
          pull_request?: unknown;
        }[] = JSON.parse(
          await gh([
            "api",
            "--paginate",
            "--slurp",
            `repos/${config.repository}/issues?state=open&labels=${encodeURIComponent(config.issueLabel)}&per_page=100`,
          ]),
        ).flat();
        return items
          .filter((item) => !item.pull_request)
          .filter((item) =>
            item.labels.some((label) => label.name === config.issueLabel),
          )
          .map(({ number, title, body, labels, assignees }) => {
            const names = labels.map((label) => label.name);
            const priority = priorityOf(names);
            return {
              number,
              title,
              body,
              labels: names,
              assignees: (assignees ?? []).map((who) => who.login),
              ...(priority === undefined ? {} : { priority }),
            };
          })
          .sort(byPriority);
      },
      lineage: async (issue) => {
        const get = async (path: string) => {
          try {
            return JSON.parse(
              await gh([
                "api",
                "--paginate",
                "--slurp",
                `repos/${config.repository}/issues/${issue.number}/${path}`,
              ]),
            );
          } catch {
            return undefined; // No parent, or the tracker does not say.
          }
        };
        const parent = (await get("parent"))?.flat?.()[0]?.number;
        const blockers = ((
          await get("dependencies/blocked_by?per_page=100")
        )?.flat() ?? []) as { number: number }[];
        return {
          spec: typeof parent === "number" ? parent : undefined,
          blockers: blockers.map((item) => item.number),
        };
      },
      // The tracker's own times: created, closed and the first assignment.
      adultHistory: async (label, recorded) => {
        const items: {
          number: number;
          created_at: string;
          closed_at: string | null;
          assignees?: unknown[];
          pull_request?: unknown;
        }[] = JSON.parse(
          await gh([
            "api",
            "--paginate",
            "--slurp",
            `repos/${config.repository}/issues?state=all&labels=${encodeURIComponent(label)}&per_page=100`,
          ]),
        ).flat();
        const found: AdultHistory[] = [];
        for (const item of items) {
          if (item.pull_request) continue;
          const have = recorded?.(item.number) ?? new Set<string>();
          if (have.has("closed")) continue;
          const entry: AdultHistory = {
            number: item.number,
            opened: Date.parse(item.created_at),
            closed: item.closed_at ? Date.parse(item.closed_at) : undefined,
          };
          if (item.assignees?.length && !have.has("claimed")) {
            const events: { event: string; created_at: string }[] = JSON.parse(
              await gh([
                "api",
                "--paginate",
                "--slurp",
                `repos/${config.repository}/issues/${item.number}/events?per_page=100`,
              ]),
            ).flat();
            const first = events.find((event) => event.event === "assigned");
            if (first) entry.assigned = Date.parse(first.created_at);
          }
          found.push(entry);
        }
        return found;
      },
      blocked: async (issue) =>
        (
          JSON.parse(
            await gh([
              "api",
              "--paginate",
              "--slurp",
              `repos/${config.repository}/issues/${issue.number}/dependencies/blocked_by?per_page=100`,
            ]),
          ).flat() as { state: string }[]
        ).some((item) => item.state === "open"),
      comments: async (issue) =>
        (
          JSON.parse(
            await gh([
              "api",
              "--paginate",
              "--slurp",
              `repos/${config.repository}/issues/${issue.number}/comments?per_page=100`,
            ]),
          ).flat() as { body: string }[]
        ).map((item) => item.body),
      requestReference: (issue) => ({
        ref: `#${issue.number}`,
        closes: `Closes #${issue.number}\n\n`,
      }),
      branch: (number) => `toddler/issue-${number}`,
      knownIssues: async () =>
        (
          JSON.parse(
            await gh([
              "api",
              "--paginate",
              "--slurp",
              `repos/${config.repository}/issues?state=all&per_page=100`,
            ]),
          ).flat() as {
            number: number;
            title: string;
            body: string | null;
            state: string;
            state_reason?: string | null;
            closed_at?: string | null;
            labels: { name: string }[];
            pull_request?: unknown;
          }[]
        )
          .filter((item) => !item.pull_request)
          .map((item) => {
            const labels = item.labels.map((label) => label.name);
            const closed = item.state === "closed";
            return {
              number: item.number,
              title: item.title,
              state: closed ? ("closed" as const) : ("open" as const),
              labels,
              key: readKey(item.body),
              closedAt: item.closed_at ? Date.parse(item.closed_at) : undefined,
              wontfix:
                closed &&
                (item.state_reason === "not_planned" ||
                  labels.includes("wontfix")),
            };
          }),
      writeRepair: async (number, repair) => {
        const base = `repos/${config.repository}/issues/${number}`;
        if (repair.body !== undefined)
          await gh([
            "api",
            "--method",
            "PATCH",
            base,
            "-f",
            `body=${repair.body}`,
          ]);
        if (repair.addLabels?.length)
          await gh([
            "api",
            "--method",
            "POST",
            `${base}/labels`,
            ...repair.addLabels.flatMap((name) => ["-f", `labels[]=${name}`]),
          ]);
        for (const blocker of repair.blockedBy ?? [])
          await findingIo.block!(number, blocker);
        return "applied" as const;
      },
      writeFinding: async (finding, role, label) => {
        const made = await createFindingIssue(
          finding,
          role,
          label === "adult" ? config.adultLabel : config.issueLabel,
          findingIo,
          config.issueLabel,
          label === "adult",
        );
        return {
          number: made.followUp ?? made.number,
          landed: "applied" as const,
        };
      },
      closeWontfixFollowUps: (role?: string) =>
        closeWontfixFollowUps(role, findingIo),
      close: async () => undefined,
      spec: async (id) => {
        const [owner, name] = config.repository.split("/");
        const result = JSON.parse(
          await gh([
            "api",
            "graphql",
            "-f",
            `query=query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { issue(number: $number) { number title body subIssues(first: 100) { nodes { number title state } } } } }`,
            "-f",
            `owner=${owner}`,
            "-f",
            `name=${name}`,
            "-F",
            `number=${id}`,
          ]),
        );
        if (result.errors?.length)
          throw new Error(JSON.stringify(result.errors));
        const issue = result.data?.repository?.issue;
        if (!issue) throw new Error(`Spec ${id} not found`);
        return {
          id: issue.number,
          title: issue.title,
          body: issue.body,
          issues: issue.subIssues.nodes.map(
            (child: { number: number; title: string; state: string }) => ({
              number: child.number,
              title: child.title,
              state: child.state.toLowerCase() as "open" | "closed",
            }),
          ),
        };
      },
    };
  }
  async base(branch?: string) {
    branch ??= JSON.parse(
      await this.gh([
        "repo",
        "view",
        this.config.repository,
        "--json",
        "defaultBranchRef",
      ]),
    ).defaultBranchRef.name;
    await fetchBase(this.root, this.config.remote, branch!, this.gitCommand);
    return { branch: branch!, ref: `${this.config.remote}/${branch}` };
  }
  // With no request to say "Closes #N", landing by push closes the forge issue itself; none when the tracker is not the forge.
  // A job that already has a request (adopted before the switch to push) stays on the request path.
  private viaPush(job: { pr?: string; hold?: boolean }) {
    return this.config.landing === "push" && !job.pr && !job.hold;
  }
  closeIssue(issue: number) {
    return this.config.issues === "forge"
      ? () =>
          this.gh([
            "issue",
            "close",
            String(issue),
            "--repo",
            this.config.repository,
          ])
      : undefined;
  }
  deliver(input: Delivery) {
    const target = this.viaPush(input) ? input.base : input.branch;
    const push = () =>
      this.git([
        "push",
        this.config.remote,
        `${input.sha}:refs/heads/${target}`,
      ]);
    return this.viaPush(input)
      ? deliverPush(push, input)
      : deliverRequest(
          this,
          push,
          this.config.landing !== "hold" && !input.hold,
          input,
        );
  }
  // One read, mapped in the seam's precedence; failing Actions jobs then get their log tails.
  async poll(job: {
    branch: string;
    sha: string;
    base: string;
    pr?: string;
  }): Promise<Polled> {
    if (this.viaPush(job))
      return pollPush(this.gitCommand, this.root, this.config.remote, job);
    const requests: GitHubRequest[] = JSON.parse(
      await this.gh([
        "pr",
        "list",
        "--repo",
        this.config.repository,
        "--head",
        job.branch,
        "--state",
        "all",
        "--json",
        "url,state,headRefOid,mergeable,mergeStateStatus,reviewDecision,autoMergeRequest,statusCheckRollup",
      ]),
    );
    const find = (state: GitHubRequest["state"]) =>
      requests.find((item) => item.state === state);
    if (find("MERGED")) return { state: "landed" };
    const pr = find("OPEN");
    if (!pr) return { state: find("CLOSED") ? "closed" : "none" };
    return { ...(await this.openState(pr)), head: pr.headRefOid };
  }
  private async openState(pr: GitHubRequest): Promise<Polled> {
    if (["REVIEW_REQUIRED", "CHANGES_REQUESTED"].includes(pr.reviewDecision!))
      return { state: "review-required" };
    // Still being computed: ask again next poll.
    if (!pr.mergeable || pr.mergeable === "UNKNOWN")
      return { state: "waiting" };
    if (pr.mergeable === "CONFLICTING" || pr.mergeStateStatus === "DIRTY")
      return { state: "conflict" };
    if (pr.mergeStateStatus === "BEHIND") return { state: "behind" };
    const checks = pr.statusCheckRollup ?? [];
    const context = (check: (typeof checks)[number]) =>
      check.__typename === "StatusContext" || check.context !== undefined;
    // Only finished CI counts: one check still running means wait for the rest.
    const pending = checks.some((check) =>
      context(check)
        ? ["PENDING", "EXPECTED"].includes(check.state!)
        : check.status !== "COMPLETED",
    );
    const failed = checks.filter((check) =>
      context(check)
        ? ["FAILURE", "ERROR"].includes(check.state!)
        : check.status === "COMPLETED" &&
          !["SUCCESS", "NEUTRAL", "SKIPPED"].includes(check.conclusion!),
    );
    if (failed.length && !pending)
      return {
        state: "ci-failed",
        checks: logTails(
          await Promise.all(
            failed.map(async (check) => {
              const link =
                (context(check) ? check.targetUrl : check.detailsUrl) ?? "";
              // Raw logs exist only for GitHub Actions jobs; other checks stay name + link.
              const job = /\/actions\/runs\/\d+\/job\/(\d+)/.exec(link)?.[1];
              return {
                name: (context(check) ? check.context : check.name) ?? "",
                link,
                log: job
                  ? await this.gh([
                      "run",
                      "view",
                      "--repo",
                      this.config.repository,
                      "--job",
                      job,
                      "--log-failed",
                    ]).catch(() => undefined)
                  : undefined,
              };
            }),
          ),
        ).checks.map(({ name, link, tail }) => ({
          name,
          link: link ?? "",
          ...(tail !== undefined && { tail }),
        })),
      };
    return { state: pr.autoMergeRequest ? "waiting" : "auto-merge-off" };
  }
  async findRequest(branch: string) {
    const requests: { url: string; state: string }[] = JSON.parse(
      await this.gh([
        "pr",
        "list",
        "--repo",
        this.config.repository,
        "--head",
        branch,
        "--state",
        "all",
        "--json",
        "url,state",
      ]),
    );
    const request = requests.find((item) => item.state !== "CLOSED");
    return request && { url: request.url, open: request.state === "OPEN" };
  }
  async openRequest(input: {
    branch: string;
    sha: string;
    base: string;
    title: string;
    body: string;
  }) {
    const directory = await mkdtemp(join(tmpdir(), "sandcastle-pr-"));
    try {
      const file = join(directory, "body.md");
      await writeFile(file, input.body, { mode: 0o600 });
      return await this.gh([
        "pr",
        "create",
        "--repo",
        this.config.repository,
        "--base",
        input.base,
        "--head",
        input.branch,
        "--title",
        input.title,
        "--body-file",
        file,
      ]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
  doctorChecks(config: Config): [string, () => Promise<string>][] {
    const checkLabel = async (name: string) => {
      const label = JSON.parse(
        await this.gh([
          "api",
          `repos/${config.repository}/labels/${encodeURIComponent(name)}`,
        ]),
      );
      if (label.name !== name)
        throw new Error(
          `Label ${name} has a different canonical name: ${label.name}`,
        );
      return name;
    };
    return [
      [
        "GitHub",
        async () => {
          const repo = JSON.parse(
            await this.gh([
              "repo",
              "view",
              this.config.repository,
              "--json",
              "nameWithOwner,viewerPermission,defaultBranchRef",
            ]),
          );
          if (!["ADMIN", "MAINTAIN", "WRITE"].includes(repo.viewerPermission))
            throw new Error(
              "Repository write permission needed to push issue branches",
            );
          if (
            config.landing === "request" &&
            !JSON.parse(await this.gh(["api", `repos/${config.repository}`]))
              .allow_auto_merge
          )
            throw new Error("Repository does not allow auto-merge");
          if (config.landing === "request" && config.mergeMethod) {
            const allowed = JSON.parse(
              await this.gh(["api", `repos/${config.repository}`]),
            );
            if (!allowed[githubMethods[config.mergeMethod].allow])
              throw new Error(
                `Repository does not allow the ${config.mergeMethod} merge method`,
              );
          }
          return `${repo.nameWithOwner}, base ${repo.defaultBranchRef.name}, ${repo.viewerPermission}, landing ${config.landing}`;
        },
      ],
      ...(config.issues === "forge"
        ? [
            [
              "Issue label",
              async () => {
                return checkLabel(config.issueLabel);
              },
            ] as [string, () => Promise<string>],
            [
              "Spec children",
              async () => {
                const [owner, name] = config.repository.split("/");
                const pages: any[] = JSON.parse(
                  await this.gh([
                    "api",
                    "graphql",
                    "--paginate",
                    "--slurp",
                    "-f",
                    `query=query($owner: String!, $name: String!, $endCursor: String) { repository(owner: $owner, name: $name) { issues(states: OPEN, first: 100, after: $endCursor) { nodes { number labels(first: 100) { nodes { name } } parent { number state } } pageInfo { hasNextPage endCursor } } } }`,
                    "-f",
                    `owner=${owner}`,
                    "-f",
                    `name=${name}`,
                  ]),
                );
                const errors = pages.flatMap((page) => page.errors ?? []);
                if (errors.length) throw new Error(JSON.stringify(errors));
                return specChildren(
                  config,
                  pages
                    .flatMap((page) => page.data.repository.issues.nodes)
                    .filter((issue: any) => issue.parent?.state === "OPEN")
                    .map((issue: any) => ({
                      number: issue.number,
                      labels: issue.labels.nodes.map(
                        (label: { name: string }) => label.name,
                      ),
                    })),
                );
              },
            ] as [string, () => Promise<string>],
          ]
        : []),
      ...(config.issues === "forge"
        ? toddlerLabels(config)
            .filter((name) => name !== config.issueLabel)
            .map((name): [string, () => Promise<string>] => [
              `Label ${name}`,
              async () => {
                return checkLabel(name);
              },
            ])
        : []),
    ];
  }
  async disableAutoMerge(url: string) {
    const pr = JSON.parse(
      await this.gh([
        "pr",
        "view",
        url,
        "--repo",
        this.config.repository,
        "--json",
        "autoMergeRequest",
      ]),
    );
    if (pr.autoMergeRequest)
      await this.gh([
        "pr",
        "merge",
        url,
        "--repo",
        this.config.repository,
        "--disable-auto",
      ]);
  }
  // Tied to the pushed SHA: a foreign push in between is never merged or armed.
  async enableAutoMerge(url: string, sha: string) {
    const repo = JSON.parse(
      await this.gh(["api", `repos/${this.config.repository}`]),
    );
    const wanted = this.config.mergeMethod;
    if (wanted && !repo[githubMethods[wanted].allow])
      throw new Error(
        `Pull request cannot be merged: repository does not allow the ${wanted} merge method`,
      );
    const { viewerDefaultMergeMethod } = wanted
      ? {}
      : JSON.parse(
          await this.gh([
            "repo",
            "view",
            this.config.repository,
            "--json",
            "viewerDefaultMergeMethod",
          ]),
        );
    const preferred = {
      MERGE: repo.allow_merge_commit && "--merge",
      SQUASH: repo.allow_squash_merge && "--squash",
      REBASE: repo.allow_rebase_merge && "--rebase",
    }[viewerDefaultMergeMethod as "MERGE" | "SQUASH" | "REBASE"];
    const method =
      (wanted && githubMethods[wanted].flag) ||
      preferred ||
      (repo.allow_merge_commit
        ? "--merge"
        : repo.allow_squash_merge
          ? "--squash"
          : repo.allow_rebase_merge
            ? "--rebase"
            : undefined);
    if (!method) throw new Error("Repository has no enabled merge method");
    const head = ["--match-head-commit", sha];
    await this.gh(["pr", "merge", url, "--auto", method, ...head]).catch(
      (error: Error) => {
        // GitHub refuses auto-merge when nothing is pending: merge now.
        if (!/clean status/i.test(error.message)) throw error;
        return this.gh(["pr", "merge", url, method, ...head]);
      },
    );
  }
}
