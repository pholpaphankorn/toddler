// Owns the GitLab forge: its merge requests, delivery and polling CI; leaves its tracker and setup to their files, and the shared forge types and other forges to theirs.
import { command, type Command } from "../../infrastructure/utils/index.ts";
import { type Config } from "../../domain/config/index.ts";
import { logTails } from "../../infrastructure/utils/index.ts";
import { type Tracker } from "../tracker/index.ts";
import type { Delivery, Forge, Polled } from "./index.ts";
import { fetchBase } from "./fetch.ts";
import { deliverJob, landsByPush } from "./deliver.ts";
import { pollPush } from "./push.ts";
import { validatePushRemote } from "./push-remote.ts";
import { gitlabClient, type GitLab, gitlabProject } from "./gitlab-api.ts";
import { gitlabTracker } from "./gitlab-tracker.ts";
import {
  gitlabDoctorChecks,
  gitlabSetupLabels,
  gitlabSignIn,
} from "./gitlab-setup.ts";
import {
  type GitLabJob,
  type GitLabProject,
  type GitLabRequest,
  type GitLabStatus,
} from "./gitlab-payloads.ts";

export class GitLabForge implements Forge {
  tracker: Tracker;
  request = { name: "merge request" };
  private project: string;
  private root: string;
  private config: Config;
  private gitCommand: Command;
  private glab: GitLab;
  constructor(
    root: string,
    config: Config,
    gitCommand: Command = command,
    glabCommand: Command = command,
  ) {
    this.root = root;
    this.config = config;
    this.gitCommand = gitCommand;
    this.glab = gitlabClient(glabCommand, root);
    this.project = gitlabProject(config);
    this.tracker = gitlabTracker(config, this.glab);
  }
  setupLabels() {
    return gitlabSetupLabels(this.config, this.glab);
  }
  signIn(step: (cli: string, status: string[], login: string[]) => void) {
    gitlabSignIn(step);
  }
  doctorChecks(config: Config) {
    return gitlabDoctorChecks(config, this.glab);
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
    const requests: unknown[] = await this.glab.list(
      `${this.project}/merge_requests?source_branch=${encodeURIComponent(branch)}&per_page=100`,
    );
    return requests.length > 0;
  }
  async openRequests() {
    const requests = await this.glab.list<GitLabRequest>(
      `${this.project}/merge_requests?state=opened&per_page=100`,
    );
    return requests.map((item) => ({
      branch: item.source_branch,
      url: item.web_url,
      head: item.sha!,
      base: item.target_branch,
    }));
  }
  async base(branch?: string) {
    branch ??= (await this.glab.api<GitLabProject>(this.project))
      .default_branch;
    await fetchBase(this.root, this.config.remote, branch!, this.gitCommand);
    return { branch: branch!, ref: `${this.config.remote}/${branch}` };
  }
  closeIssue(issue: number) {
    return this.config.issues === "forge"
      ? () =>
          this.glab.api(`${this.project}/issues/${issue}`, [
            "-X",
            "PUT",
            "-f",
            "state_event=close",
          ])
      : undefined;
  }
  deliver(input: Delivery) {
    return deliverJob(this, this.config, this.gitCommand, this.root, input);
  }
  // The list finds the request; the open one is read again for its head pipeline, which the list leaves out.
  async poll(job: {
    branch: string;
    sha: string;
    base: string;
    pr?: string;
  }): Promise<Polled> {
    if (landsByPush(this.config, job))
      return pollPush(this.gitCommand, this.root, this.config.remote, job);
    const requests = await this.glab.list<GitLabRequest>(
      `${this.project}/merge_requests?source_branch=${encodeURIComponent(job.branch)}&per_page=100`,
    );
    if (requests.some((item) => item.state === "merged"))
      return { state: "landed" };
    // `locked` is a request GitLab is merging right now.
    if (requests.some((item) => item.state === "locked"))
      return { state: "waiting" };
    const listed = requests.find((item) => item.state === "opened");
    if (!listed) return { state: requests.length ? "closed" : "none" };
    const mr = await this.glab.api<GitLabRequest>(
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
      await this.glab.list<GitLabJob>(
        `${this.project}/pipelines/${pipeline.id}/jobs?scope[]=failed&per_page=100`,
      )
    ).filter((job) => !job.allow_failure);
    if (jobs.length)
      return logTails(
        await Promise.all(
          jobs.map(async (job) => ({
            name: job.name,
            link: job.web_url ?? "",
            // shortcut: a trace over the 8 MB command buffer gives no tail; stream it if that bites.
            log: await this.glab
              .cli(["api", `${this.project}/jobs/${job.id}/trace`])
              .catch(() => undefined),
          })),
        ),
      ).checks.map(({ name, link, tail }) => ({
        name,
        link: link ?? "",
        ...(tail !== undefined && { tail }),
      }));
    const statuses = (
      await this.glab.list<GitLabStatus>(
        `${this.project}/repository/commits/${sha}/statuses?pipeline_id=${pipeline.id}&per_page=100`,
      )
    ).filter((item) => item.status === "failed" && !item.allow_failure);
    // Nothing named (e.g. an invalid .gitlab-ci.yml): the pipeline itself is the failing check.
    return statuses.length
      ? statuses.map((item) => ({
          name: item.name,
          link: item.target_url ?? "",
        }))
      : [{ name: "pipeline", link: pipeline.web_url ?? "" }];
  }
  async findRequest(branch: string) {
    const requests = await this.glab.list<GitLabRequest>(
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
    const result = await this.glab.api<GitLabRequest>(
      `${this.project}/merge_requests`,
      [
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
      ],
    );
    return result.web_url;
  }
  async disableAutoMerge(url: string) {
    const iid = /\/merge_requests\/(\d+)/.exec(url)?.[1];
    if (!iid) throw new Error("Invalid GitLab merge request URL");
    const mr = await this.glab.api<GitLabRequest>(
      `${this.project}/merge_requests/${iid}`,
    );
    if (mr.merge_when_pipeline_succeeds)
      await this.glab.api(
        `${this.project}/merge_requests/${iid}/cancel_merge_when_pipeline_succeeds`,
        ["--method", "POST"],
      );
  }
  // Any source push aborts auto-merge, so deliver re-enables it each time, tied to the pushed SHA (409 if the head moved).
  async enableAutoMerge(url: string, sha: string) {
    const iid = /\/merge_requests\/(\d+)/.exec(url)?.[1];
    if (!iid) throw new Error("Invalid GitLab merge request URL");
    const method = this.config.mergeMethod;
    // shortcut: GitLab rebase is its own call (PUT .../rebase) not yet checked on a real project; refused until it is.
    if (method === "rebase")
      throw new Error(
        "Merge request cannot be merged: the rebase merge method is not supported on GitLab yet",
      );
    await this.glab.api(`${this.project}/merge_requests/${iid}/merge`, [
      "--method",
      "PUT",
      "--field",
      "auto_merge=true",
      ...(method ? ["--field", `squash=${method === "squash"}`] : []),
      "--raw-field",
      `sha=${sha}`,
    ]);
  }
}
