import { mkdtemp, writeFile, rm, stat } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type Issue, ready } from "./issues/index.ts";
import { command, type Command } from "./process.ts";
import { type Config } from "./config/index.ts";
import { logTails } from "./logtail.ts";
import { HostError } from "./errors.ts";
import { type AdultHistory, type Spec, type Tracker } from "./tracker/index.ts";
import { FilesTracker } from "./tracker/files.ts";

export async function validatePushRemote(
  run: Command,
  remote: string,
  repository: string,
  forge: string,
): Promise<void> {
  const destinations = await run("git", [
    "remote",
    "get-url",
    "--push",
    "--all",
    remote,
  ]);
  for (const destination of destinations.split("\n")) {
    let path: string;
    try {
      path = new URL(destination).pathname.replace(/^\//, "");
    } catch {
      path = destination.match(/^[^/]+:(.+)$/)?.[1] ?? "";
    }
    if (path.replace(/\.git\/?$/, "").replace(/\/$/, "") !== repository)
      throw new Error(
        `Configured push remote does not match the ${forge === "gitlab" ? "GitLab" : "GitHub"} repository`,
      );
  }
}
export interface Delivery {
  signal?: AbortSignal;
  branch: string;
  sha: string;
  base: string;
  title: string;
  body: string;
}
export type Delivered =
  | { state: "landed" | "moved" }
  | { state: "waiting"; url: string }
  | { state: "refused"; reason: string }
  // Only NoneForge: the checked-out base has uncommitted edits the landing would touch; wait for phol to commit them.
  | { state: "uncommitted"; paths: string[] };
// `head`: the open request's head commit where the forge reports it; landing decides whether it is toddler's.
export type Polled = (
  | {
      state:
        | "none"
        | "landed"
        | "closed"
        | "review-required"
        | "conflict"
        | "behind"
        | "auto-merge-off"
        | "waiting";
    }
  | {
      state: "ci-failed";
      checks: { name: string; link: string; tail?: string }[];
    }
) & { head?: string };
export interface Forge {
  tracker?: Tracker;
  base(branch?: string): Promise<{ branch: string; ref: string }>;
  // Hands over one finished SHA; only NoneForge returns landed or moved.
  deliver(job: Delivery): Promise<Delivered>;
  // `base` is the base branch name; only NoneForge needs it.
  poll(job: { branch: string; sha: string; base: string }): Promise<Polled>;
  doctorChecks(config: Config): [string, () => Promise<string>][];
  // What this forge calls its requests; none on NoneForge.
  request?: { name: string };
  // True when the branch has an open, merged or closed request.
  hasRequest(branch: string): Promise<boolean>;
  // Every open request: its branch, address, head commit and base branch. Resume adopts the toddler ones; none on NoneForge.
  openRequests?(): Promise<
    { branch: string; url: string; head: string; base: string }[]
  >;
  // `toddler setup`'s sign-in; `step` runs one CLI's status check, else its login.
  signIn?(step: (cli: string, status: string[], login: string[]) => void): void;
  setupLabels?(): Promise<
    { name: string; operation: "lookup" | "create" | "conflict" }[]
  >;
  // Start-of-run check that the push remote is this forge's repository; none on NoneForge.
  validatePushRemote?(run: Command): Promise<void>;
}
const toddlerLabels = (config: Config) => [
  ...new Set([
    config.issueLabel,
    config.parallelLabel,
    config.adultLabel,
    ...config.blockedLabels,
  ]),
];

async function setupLabels(
  config: Config,
  run: (args: string[]) => Promise<unknown>,
  path: string,
  color: string,
  existing: () => Promise<string[]>,
  caseInsensitive = false,
): Promise<{ name: string; operation: "lookup" | "create" | "conflict" }[]> {
  const failed: {
    name: string;
    operation: "lookup" | "create" | "conflict";
  }[] = [];
  let names: string[];
  try {
    names = await existing();
  } catch {
    return toddlerLabels(config).map((name) => ({ name, operation: "lookup" }));
  }
  for (const name of toddlerLabels(config)) {
    if (names.includes(name)) continue;
    if (
      caseInsensitive &&
      names.some((existing) => existing.toLowerCase() === name.toLowerCase())
    ) {
      failed.push({ name, operation: "conflict" });
      continue;
    }
    try {
      await run([
        "api",
        path,
        "-X",
        "POST",
        "-f",
        `name=${name}`,
        "-f",
        `color=${color}`,
      ]);
      names.push(name);
    } catch {
      failed.push({ name, operation: "create" });
    }
  }
  return failed;
}
// Shared by GitHub and GitLab: push the exact SHA, reuse or open the request, (re)enable auto-merge.
async function deliverRequest(
  forge: {
    findRequest(
      branch: string,
    ): Promise<{ url: string; open: boolean } | undefined>;
    openRequest(input: Delivery): Promise<string>;
    enableAutoMerge(url: string, sha: string): Promise<void>;
  },
  push: () => Promise<unknown>,
  autoMerge: boolean,
  input: Delivery,
): Promise<Delivered> {
  // Plain push, no lease or force: a rejection (someone else pushed, protected branch) is never worked around.
  try {
    await push();
  } catch (error) {
    // Only a real rejection is refused; a rate limit or network error is the caller's to retry.
    if (
      classifyForgeError(error) === "rate-limit" ||
      !isRejection((error as Error).message)
    )
      throw new PushFailed(error);
    return {
      state: "refused",
      reason: `Push of ${input.sha} to ${input.branch} was rejected: ${(error as Error).message}`,
    };
  }
  input.signal?.throwIfAborted();
  let url: string;
  try {
    const existing = await forge.findRequest(input.branch);
    input.signal?.throwIfAborted();
    url = existing?.open ? existing.url : await forge.openRequest(input);
  } catch (error) {
    if (error instanceof HostError) throw error;
    throw new PushFailed(error);
  }
  if (autoMerge) {
    input.signal?.throwIfAborted();
    try {
      await forge.enableAutoMerge(url, input.sha);
    } catch (error) {
      if (
        classifyForgeError(error) === "rate-limit" ||
        !isRejection((error as Error).message)
      )
        throw new PushFailed(error, true);
      return {
        state: "refused",
        reason: `Could not enable auto-merge on ${url}: ${(error as Error).message}`,
      };
    }
  }
  return { state: "waiting", url };
}
// What a failed command says for itself: its stderr, never its message, which repeats the arguments (a title like "bad credentials").
export const errorText = (error: unknown): string => {
  const stderr = (error as { stderr?: unknown })?.stderr;
  return typeof stderr === "string"
    ? stderr
    : String((error as Error)?.message ?? error);
};
// What a failed forge call means for the run: a rate limit sleeps, an expired login ends it, anything else (5xx, timeout, unknown) backs off.
export const classifyForgeError = (
  error: unknown,
): "rate-limit" | "auth" | "transient" => {
  const text = errorText(error);
  if (/rate limit|HTTP 429|too many requests|abuse detection/i.test(text))
    return "rate-limit";
  if (
    /gh auth login|glab auth login|not logged in|HTTP 401|401 unauthorized|bad credentials|authentication (required|failed)|token.*(expired|invalid)/i.test(
      text,
    )
  )
    return "auth";
  return "transient";
};

// One base fetch at a time per repo and branch: a caller asking while one is in flight shares its result.
const fetching = new Map<string, Promise<void>>();
export const fetchTiming = {
  retryMs: 3_000,
  giveUpMs: 60_000,
  staleLockMs: 10 * 60_000,
  sleep: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
};
// A ref lock held by someone else (an IDE fetch) is waited out for up to 1 min; one over 10 min old is a killed git's, and deleted. Any other failure is thrown for the run's own retry policy.
// git 2.52 and 2.53 report a held lock only as "fetching ref <ref> failed: reference already exists", naming no lock file, so `lockOf` asks git where that ref's lock lives. Other gits say "cannot lock ref ... Unable to create '<lock>'".
async function fetchLocked(
  run: () => Promise<string>,
  lockOf: (ref: string) => Promise<string>,
): Promise<void> {
  const started = Date.now();
  for (;;) {
    try {
      await run();
      return;
    } catch (error) {
      const text = errorText(error);
      const ref = text.match(
        /fetching ref (\S+) failed: reference already exists/,
      )?.[1];
      if (!ref && !/cannot lock ref/i.test(text)) throw error;
      const lock = ref
        ? await lockOf(ref)
        : text.match(/Unable to create '([^']+\.lock)'/)?.[1];
      if (lock) {
        const age = await stat(lock).then(
          (info) => Date.now() - info.mtimeMs,
          () => undefined,
        );
        if (age !== undefined && age > fetchTiming.staleLockMs) {
          await rm(lock, { force: true });
          continue;
        }
      }
      if (Date.now() - started >= fetchTiming.giveUpMs) throw error;
      await fetchTiming.sleep(fetchTiming.retryMs);
    }
  }
}
function fetchBase(
  root: string,
  remote: string,
  branch: string,
  run: Command,
): Promise<void> {
  const key = `${root}\0${remote}\0${branch}`;
  let pending = fetching.get(key);
  if (!pending) {
    pending = fetchLocked(
      () => run("git", ["fetch", remote, branch], { cwd: root }),
      async (ref) =>
        resolve(
          root,
          await run("git", ["rev-parse", "--git-path", `${ref}.lock`], {
            cwd: root,
          }),
        ),
    ).finally(() => fetching.delete(key));
    fetching.set(key, pending);
  }
  return pending;
}
// A push that failed without the forge rejecting it (network, timeout): try again later.
export class PushFailed extends Error {
  // `enable`: the push and request went through, only turning on auto-merge failed.
  enable: boolean;
  constructor(cause: unknown, enable = false) {
    super((cause as Error).message, { cause });
    this.enable = enable;
  }
}
// A forge read (the base branch) failed inside the landing lock: backed off outside it, never counted as a push failure.
export class BaseFailed extends PushFailed {}
// What a forge says when it turns a push or merge down.
export const isRejection = (message: string) =>
  /! \[(remote )?rejected\]|remote rejected|protected branch|\b403\b|\bHTTP 406\b|cannot be merged|permission denied|permission to .* denied|not allowed to push/i.test(
    message,
  );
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
// Open spec children toddler would never pick: no issueLabel, and not adult/blocked on purpose.
function specChildren(
  config: Config,
  children: { number: number; labels: string[] }[],
): string {
  const checked = children.filter((child) =>
    ready({ labels: child.labels } as Issue, config),
  );
  const missing = checked
    .filter((child) => !child.labels.includes(config.issueLabel))
    .map((child) => child.number)
    .sort((a, b) => a - b);
  if (!missing.length)
    return `${checked.length} open, all labelled ${config.issueLabel}`;
  throw new Error(
    `${missing.length} missing ${config.issueLabel}: ${missing
      .slice(0, 10)
      .map((number) => `#${number}`)
      .join(
        ", ",
      )}${missing.length > 10 ? ` (+${missing.length - 10} more)` : ""}`,
  );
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
    this.tracker = {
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
          .sort((a, b) => a.number - b.number)
          .map(({ number, title, body, labels, assignees }) => ({
            number,
            title,
            body,
            labels: labels.map((label) => label.name),
            assignees: (assignees ?? []).map((who) => who.login),
          }));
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
  deliver(input: Delivery) {
    return deliverRequest(
      this,
      () =>
        this.git([
          "push",
          this.config.remote,
          `${input.sha}:refs/heads/${input.branch}`,
        ]),
      this.config.autoMerge,
      input,
    );
  }
  // One read, mapped in the seam's precedence; failing Actions jobs then get their log tails.
  async poll(job: {
    branch: string;
    sha: string;
    base: string;
  }): Promise<Polled> {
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
            config.autoMerge &&
            !JSON.parse(await this.gh(["api", `repos/${config.repository}`]))
              .allow_auto_merge
          )
            throw new Error("Repository does not allow auto-merge");
          return `${repo.nameWithOwner}, base ${repo.defaultBranchRef.name}, ${repo.viewerPermission}`;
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
  // Tied to the pushed SHA: a foreign push in between is never merged or armed.
  async enableAutoMerge(url: string, sha: string) {
    const repo = JSON.parse(
      await this.gh(["api", `repos/${this.config.repository}`]),
    );
    const { viewerDefaultMergeMethod } = JSON.parse(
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
interface GitLabRequest {
  iid: number;
  web_url: string;
  state: "opened" | "merged" | "closed" | "locked";
  sha?: string;
  detailed_merge_status?: string;
  has_conflicts?: boolean;
  merge_when_pipeline_succeeds?: boolean;
  head_pipeline?: { id: number; status: string; web_url?: string } | null;
}
export class GitLabForge implements Forge {
  tracker: Tracker;
  request = { name: "merge request" };
  setupLabels() {
    return setupLabels(
      this.config,
      (args) => this.glabCommand("glab", args, { cwd: this.root }),
      `${this.project}/labels`,
      "#ededed",
      async () =>
        (await this.list(`${this.project}/labels?per_page=100`)).map(
          (label) => label.name,
        ),
    );
  }
  signIn(step: (cli: string, status: string[], login: string[]) => void) {
    const host = spawnSync("glab", ["config", "get", "host"], {
      encoding: "utf8",
    }).stdout?.trim();
    step(
      "glab",
      ["auth", "status"],
      ["auth", "login", "--hostname", host || "gitlab.com"],
    );
  }
  validatePushRemote(run: Command) {
    return validatePushRemote(
      run,
      this.config.remote,
      this.config.repository,
      "gitlab",
    );
  }
  async hasRequest(branch: string): Promise<boolean> {
    const requests: unknown[] = await this.list(
      `${this.project}/merge_requests?source_branch=${encodeURIComponent(branch)}&per_page=100`,
    );
    return requests.length > 0;
  }
  async openRequests() {
    const requests = await this.list(
      `${this.project}/merge_requests?state=opened&per_page=100`,
    );
    return requests.map((item: any) => ({
      branch: item.source_branch,
      url: item.web_url,
      head: item.sha,
      base: item.target_branch,
    }));
  }
  private project: string;
  private root: string;
  private config: Config;
  private gitCommand: Command;
  private glabCommand: Command;
  constructor(
    root: string,
    config: Config,
    gitCommand: Command = command,
    glabCommand: Command = command,
  ) {
    this.root = root;
    this.config = config;
    this.gitCommand = gitCommand;
    this.glabCommand = glabCommand;
    this.project = `projects/${encodeURIComponent(config.repository)}`;
    this.tracker = {
      issues: async () =>
        (
          await this.list(
            `${this.project}/issues?state=opened&labels=${encodeURIComponent(config.issueLabel)}&per_page=100`,
          )
        )
          .filter((item: any) => item.labels.includes(config.issueLabel))
          .map((item: any) => ({
            number: item.iid,
            title: item.title,
            body: item.description,
            labels: item.labels,
            assignees: (item.assignees ?? []).map((who: any) => who.username),
          }))
          .sort((a: Issue, b: Issue) => a.number - b.number),
      // Spec and blockers are the lines the issue body carries.
      lineage: (issue) => {
        const lines = (issue.body ?? "").split(/\r?\n/);
        const spec = lines
          .map((line) => /^Spec:\s*#(\d+)\s*$/i.exec(line)?.[1])
          .find(Boolean);
        return {
          spec: spec ? Number(spec) : undefined,
          blockers: lines.flatMap((line) =>
            [
              ...(/^Blocked by:\s*(.*)$/i.exec(line)?.[1] ?? "").matchAll(
                /#(\d+)/g,
              ),
            ].map((ref) => Number(ref[1])),
          ),
        };
      },
      // The tracker's own times: created, closed and the first assignment.
      adultHistory: async (label, recorded) => {
        const items = await this.list(
          `${this.project}/issues?state=all&labels=${encodeURIComponent(label)}&per_page=100`,
        );
        const found: AdultHistory[] = [];
        for (const item of items) {
          const have = recorded?.(item.iid) ?? new Set<string>();
          if (have.has("closed")) continue;
          const entry: AdultHistory = {
            number: item.iid,
            opened: Date.parse(item.created_at),
            closed: item.closed_at ? Date.parse(item.closed_at) : undefined,
          };
          if (item.assignees?.length && !have.has("claimed")) {
            const notes = await this.list(
              `${this.project}/issues/${item.iid}/notes?sort=asc&per_page=100`,
            );
            const first = notes.find(
              (note: any) => note.system && /^assigned to /i.test(note.body),
            );
            if (first) entry.assigned = Date.parse(first.created_at);
          }
          found.push(entry);
        }
        return found;
      },
      blocked: async (issue) => {
        const links = await this.list(
          `${this.project}/issues/${issue.number}/links?per_page=100`,
        );
        if (
          links.some(
            (item: any) =>
              item.link_type === "is_blocked_by" && item.state === "opened",
          )
        )
          return true;
        for (const line of (issue.body ?? "").split(/\r?\n/)) {
          const match = /^Blocked by:\s*(.*)$/i.exec(line);
          if (!match) continue;
          if (!/^#\d+(?:\s*,\s*#\d+)*\s*$/.test(match[1])) {
            console.error(
              `[issue #${issue.number}] unresolvable blocker: ${line}`,
            );
            return true;
          }
          for (const ref of match[1].matchAll(/#(\d+)/g)) {
            let blocker;
            try {
              blocker = await this.api(`${this.project}/issues/${ref[1]}`);
            } catch (error) {
              // Only a blocker that does not exist is an ordinary blocked result; rate limits, logins and outages are the caller's.
              if (!/\b404\b|not found/i.test(errorText(error))) throw error;
              console.error(
                `[issue #${issue.number}] unresolvable blocker: ${line} (${(error as Error).message})`,
              );
              return true;
            }
            if (blocker.state === "opened") return true;
          }
        }
        return false;
      },
      comments: async (issue) =>
        (
          await this.list(
            `${this.project}/issues/${issue.number}/notes?per_page=100`,
          )
        ).map((item: any) => item.body),
      requestReference: (issue) => ({
        ref: `#${issue.number}`,
        closes: `Closes #${issue.number}\n\n`,
      }),
      branch: (number) => `toddler/issue-${number}`,
      close: async () => undefined,
      spec: async (id) => {
        const spec = await this.api(`${this.project}/issues/${id}`);
        const items = await this.list(
          `${this.project}/issues?scope=all&per_page=100`,
        );
        const issues: Spec["issues"] = [];
        for (const item of items) {
          const lines = (item.description ?? "")
            .split(/\r?\n/)
            .filter((line: string) => /^Spec:/i.test(line));
          if (
            !lines.some((line: string) =>
              new RegExp(`^Spec:\\s*#${id}\\s*$`, "i").test(line),
            )
          )
            continue;
          if (lines.length > 1)
            throw new Error(`Issue #${item.iid} has duplicate Spec: lines`);
          issues.push({
            number: item.iid,
            title: item.title,
            state: item.state === "opened" ? "open" : "closed",
          });
        }
        return {
          id: spec.iid,
          title: spec.title,
          body: spec.description ?? "",
          issues,
        };
      },
    };
  }
  private async api(path: string, args: string[] = []) {
    return JSON.parse(
      await this.glabCommand("glab", ["api", path, ...args], {
        cwd: this.root,
      }),
    );
  }
  private async list(path: string): Promise<any[]> {
    const output = await this.glabCommand(
      "glab",
      ["api", path, "--paginate", "--output", "ndjson"],
      { cwd: this.root },
    );
    return output
      .split("\n")
      .filter(Boolean)
      .flatMap((line) => JSON.parse(line));
  }
  async base(branch?: string) {
    branch ??= (await this.api(this.project)).default_branch;
    await fetchBase(this.root, this.config.remote, branch!, this.gitCommand);
    return { branch: branch!, ref: `${this.config.remote}/${branch}` };
  }
  deliver(input: Delivery) {
    return deliverRequest(
      this,
      () =>
        this.gitCommand(
          "git",
          [
            "push",
            this.config.remote,
            `${input.sha}:refs/heads/${input.branch}`,
          ],
          { cwd: this.root },
        ),
      this.config.autoMerge,
      input,
    );
  }
  // The list finds the request; the open one is read again for its head pipeline, which the list leaves out.
  async poll(job: {
    branch: string;
    sha: string;
    base: string;
  }): Promise<Polled> {
    const requests: GitLabRequest[] = await this.list(
      `${this.project}/merge_requests?source_branch=${encodeURIComponent(job.branch)}&per_page=100`,
    );
    if (requests.some((item) => item.state === "merged"))
      return { state: "landed" };
    // `locked` is a request GitLab is merging right now.
    if (requests.some((item) => item.state === "locked"))
      return { state: "waiting" };
    const listed = requests.find((item) => item.state === "opened");
    if (!listed) return { state: requests.length ? "closed" : "none" };
    const mr: GitLabRequest = await this.api(
      `${this.project}/merge_requests/${listed.iid}`,
    );
    return { ...(await this.openState(mr)), head: mr.sha };
  }
  private async openState(mr: GitLabRequest): Promise<Polled> {
    const status = mr.detailed_merge_status ?? "checking";
    if (["not_approved", "requested_changes"].includes(status))
      return { state: "review-required" };
    // Still being computed: ask again next poll.
    if (
      ["checking", "unchecked", "preparing", "approvals_syncing"].includes(
        status,
      )
    )
      return { state: "waiting" };
    if (status === "conflict" || mr.has_conflicts) return { state: "conflict" };
    if (status === "need_rebase") return { state: "behind" };
    // Only finished pipelines count; a canceled one never merges either.
    const pipeline = mr.head_pipeline;
    if (pipeline && ["failed", "canceled"].includes(pipeline.status))
      return {
        state: "ci-failed",
        checks: await this.failedChecks(pipeline, mr.sha!),
      };
    return {
      state: mr.merge_when_pipeline_succeeds ? "waiting" : "auto-merge-off",
    };
  }
  // Failing jobs minus allow_failure ones, each with its trace's tail; external CI gives name + link.
  private async failedChecks(
    pipeline: NonNullable<GitLabRequest["head_pipeline"]>,
    sha: string,
  ) {
    const jobs = (
      await this.list(
        `${this.project}/pipelines/${pipeline.id}/jobs?scope[]=failed&per_page=100`,
      )
    ).filter((job) => !job.allow_failure);
    if (jobs.length)
      return logTails(
        await Promise.all(
          jobs.map(async (job) => ({
            name: job.name as string,
            link: (job.web_url as string) ?? "",
            // shortcut: a trace over the 8 MB command buffer gives no tail; stream it if that bites.
            log: await this.glabCommand(
              "glab",
              ["api", `${this.project}/jobs/${job.id}/trace`],
              { cwd: this.root },
            ).catch(() => undefined),
          })),
        ),
      ).checks.map(({ name, link, tail }) => ({
        name,
        link: link ?? "",
        ...(tail !== undefined && { tail }),
      }));
    const statuses = (
      await this.list(
        `${this.project}/repository/commits/${sha}/statuses?pipeline_id=${pipeline.id}&per_page=100`,
      )
    ).filter((item) => item.status === "failed" && !item.allow_failure);
    // Nothing named (e.g. an invalid .gitlab-ci.yml): the pipeline itself is the failing check.
    return statuses.length
      ? statuses.map((item) => ({
          name: item.name as string,
          link: (item.target_url as string) ?? "",
        }))
      : [{ name: "pipeline", link: pipeline.web_url ?? "" }];
  }
  async findRequest(branch: string) {
    const requests = await this.list(
      `${this.project}/merge_requests?source_branch=${encodeURIComponent(branch)}&per_page=100`,
    );
    const request = requests.find(
      (item) => item.state === "opened" || item.state === "merged",
    );
    return (
      request && { url: request.web_url, open: request.state === "opened" }
    );
  }
  async openRequest(input: {
    branch: string;
    sha: string;
    base: string;
    title: string;
    body: string;
  }) {
    const result = await this.api(`${this.project}/merge_requests`, [
      "--method",
      "POST",
      "--raw-field",
      `source_branch=${input.branch}`,
      "--raw-field",
      `target_branch=${input.base}`,
      "--raw-field",
      `title=${input.title}`,
      "--raw-field",
      `description=${input.body}`,
    ]);
    return result.web_url as string;
  }
  doctorChecks(config: Config): [string, () => Promise<string>][] {
    let labels: Promise<string[]> | undefined;
    const labelExists = async (name: string) =>
      (
        await (labels ??= this.list(`${this.project}/labels?per_page=100`).then(
          (items) => items.map((item) => item.name),
        ))
      ).includes(name);
    return [
      [
        "GitLab",
        async () => {
          const project = await this.api(this.project);
          if (
            Math.max(
              project.permissions?.project_access?.access_level ?? 0,
              project.permissions?.group_access?.access_level ?? 0,
            ) < 30
          )
            throw new Error("Developer access needed to push issue branches");
          return `${project.path_with_namespace}, base ${project.default_branch}`;
        },
      ],
      ...(config.issues === "forge"
        ? [
            [
              "Issue label",
              async () => {
                if (!(await labelExists(config.issueLabel)))
                  throw new Error(`Label not found: ${config.issueLabel}`);
                return config.issueLabel;
              },
            ] as [string, () => Promise<string>],
            [
              "Spec children",
              async () => {
                const issues = (
                  await this.list(
                    `${this.project}/issues?state=opened&per_page=100`,
                  )
                ).map((item) => ({
                  number: item.iid as number,
                  labels: item.labels as string[],
                  specs: (item.description ?? "")
                    .split(/\r?\n/)
                    .flatMap((line: string) => {
                      const match = /^Spec:\s*#(\d+)\s*$/i.exec(line);
                      return match ? [Number(match[1])] : [];
                    }) as number[],
                }));
                const open = new Map<number, boolean>();
                for (const id of new Set(issues.flatMap((item) => item.specs)))
                  open.set(
                    id,
                    (await this.api(`${this.project}/issues/${id}`)).state ===
                      "opened",
                  );
                return specChildren(
                  config,
                  issues.filter((item) =>
                    item.specs.some((id) => open.get(id)),
                  ),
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
                if (!(await labelExists(name)))
                  throw new Error(`Label not found: ${name}`);
                return name;
              },
            ])
        : []),
    ];
  }
  // Any source push aborts auto-merge, so deliver re-enables it each time, tied to the pushed SHA (409 if the head moved).
  async enableAutoMerge(url: string, sha: string) {
    const iid = /\/merge_requests\/(\d+)/.exec(url)?.[1];
    if (!iid) throw new Error("Invalid GitLab merge request URL");
    await this.api(`${this.project}/merge_requests/${iid}/merge`, [
      "--method",
      "PUT",
      "--field",
      "auto_merge=true",
      "--raw-field",
      `sha=${sha}`,
    ]);
  }
}
// Local landing: the base branch only moves by a fast-forward to the exact SHA, never under a dirty checkout.
export class NoneForge implements Forge {
  request?: { name: string };
  async hasRequest(): Promise<boolean> {
    return false;
  }
  private root: string;
  private gitCommand: Command;
  constructor(root: string, gitCommand: Command = command) {
    this.root = root;
    this.gitCommand = gitCommand;
  }
  private git(args: string[], raw = false) {
    return this.gitCommand("git", args, { cwd: this.root, raw });
  }
  private async ancestor(older: string, newer: string) {
    try {
      await this.git(["merge-base", "--is-ancestor", older, newer]);
      return true;
    } catch (error) {
      if ((error as { code?: unknown }).code === 1) return false;
      throw error;
    }
  }
  async base(branch?: string) {
    branch ??= await this.git(["branch", "--show-current"]);
    if (!branch)
      throw new Error("Check out a branch for local issues to start from");
    return { branch, ref: `refs/heads/${branch}` };
  }
  // Dirty, staged and untracked paths of the checkout (ignored files left out).
  private async edited(): Promise<Set<string>> {
    const lists = await Promise.all([
      this.git(["diff", "--name-only", "-z", "--no-renames"], true),
      this.git(["diff", "--cached", "--name-only", "-z", "--no-renames"], true),
      this.git(["ls-files", "-z", "--others", "--exclude-standard"], true),
    ]);
    return new Set(lists.flatMap((list) => list.split("\0")).filter(Boolean));
  }
  async deliver(input: Delivery): Promise<Delivered> {
    const ref = `refs/heads/${input.base}`;
    let current = "";
    try {
      current = await this.git(["rev-parse", ref]);
      if (!(await this.ancestor(current, input.sha))) return { state: "moved" };
      if ((await this.git(["branch", "--show-current"])) === input.base) {
        // phol's uncommitted edits are never touched: only a landing that overlaps them waits.
        const edited = await this.edited();
        const overlap = (
          await this.git(
            ["diff", "--name-only", "-z", "--no-renames", current, input.sha],
            true,
          )
        )
          .split("\0")
          .filter((path) => edited.has(path));
        if (overlap.length) return { state: "uncommitted", paths: overlap };
        if ((await this.git(["branch", "--show-current"])) !== input.base)
          return { state: "uncommitted", paths: [] };
        input.signal?.throwIfAborted();
        try {
          await this.git([
            "merge",
            "--ff-only",
            "--no-overwrite-ignore",
            "--no-autostash",
            input.sha,
          ]);
        } catch {
          // Refused (say, an untracked file in the way): the base is unchanged, so wait like an overlap.
          if ((await this.git(["rev-parse", ref])) === current)
            return { state: "uncommitted", paths: [] };
          throw new Error("base moved");
        }
      } else {
        input.signal?.throwIfAborted();
        await this.git(["update-ref", ref, input.sha, current]);
      }
      if ((await this.git(["rev-parse", ref])) !== input.sha)
        return { state: "moved" };
      return { state: "landed" };
    } catch (error) {
      if (input.signal?.aborted) throw error;
      // Compare-and-swap lost: the base moved since it was read.
      try {
        if ((await this.git(["rev-parse", ref])) !== current)
          return { state: "moved" };
      } catch {}
      return { state: "refused", reason: (error as Error).message };
    }
  }
  async poll(job: {
    branch: string;
    sha: string;
    base: string;
  }): Promise<Polled> {
    return {
      state: (await this.ancestor(job.sha, `refs/heads/${job.base}`))
        ? "landed"
        : "none",
    };
  }
  doctorChecks(config: Config): [string, () => Promise<string>][] {
    return [
      [
        "Forge",
        async () =>
          `none (nothing pushed; autoMerge ${config.autoMerge ? "on" : "off"})`,
      ],
    ];
  }
}
export function connect(
  root: string,
  config: Config,
  git: Command = command,
  gh: Command = command,
) {
  const forge: Forge =
    config.forge === "none"
      ? new NoneForge(root, git)
      : config.forge === "gitlab"
        ? new GitLabForge(root, config, git, gh)
        : new GitHubForge(root, config, git, gh);
  const tracker =
    config.issues === "files"
      ? new FilesTracker(root, git, config.issueLabel)
      : forge.tracker!;
  return { forge, tracker };
}
