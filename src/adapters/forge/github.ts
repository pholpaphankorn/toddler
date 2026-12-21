// Owns the GitHub forge: its requests, delivery and polling CI; leaves its tracker and setup to their files, and the shared forge types and other forges to theirs.
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { command, type Command } from "../../infrastructure/utils/index.ts";
import { type Config } from "../../domain/config/index.ts";
import { logTails } from "../../infrastructure/utils/index.ts";
import { type Tracker } from "../tracker/index.ts";
import type { Delivery, Forge, Polled } from "./index.ts";
import { fetchBase } from "./fetch.ts";
import { deliverJob, landsByPush } from "./deliver.ts";
import { pollPush } from "./push.ts";
import { validatePushRemote } from "./push-remote.ts";
import { githubTracker } from "./github-tracker.ts";
import {
  githubDoctorChecks,
  githubMethods,
  githubSetupLabels,
  githubSignIn,
} from "./github-setup.ts";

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
    this.tracker = githubTracker(config, (args) => this.gh(args));
  }
  setupLabels() {
    return githubSetupLabels(this.config, (args) => this.gh(args));
  }
  signIn(step: (cli: string, status: string[], login: string[]) => void) {
    githubSignIn(step);
  }
  doctorChecks(config: Config) {
    return githubDoctorChecks(config, (args) => this.gh(args));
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
    return deliverJob(this, this.config, this.gitCommand, this.root, input);
  }
  // One read, mapped in the seam's precedence; failing Actions jobs then get their log tails.
  async poll(job: {
    branch: string;
    sha: string;
    base: string;
    pr?: string;
  }): Promise<Polled> {
    if (landsByPush(this.config, job))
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
