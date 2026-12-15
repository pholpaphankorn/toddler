import { spawnSync } from "node:child_process";
import { type Issue } from "./issues/index.ts";
import { command, type Command } from "./process.ts";
import { type Config } from "./config/index.ts";
import { logTails } from "./logtail.ts";
import { type AdultHistory, type Spec, type Tracker } from "./tracker/index.ts";
import type { Delivered, Delivery, Forge, Polled } from "./forge/index.ts";
import { validatePushRemote } from "./forge/push-remote.ts";
import { errorText } from "./forge/errors.ts";
import { fetchBase } from "./forge/fetch.ts";
import { deliverRequest } from "./forge/request.ts";
import { setupLabels, specChildren, toddlerLabels } from "./forge/labels.ts";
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
