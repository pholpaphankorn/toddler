// Owns the GitLab forge: merge requests, delivery and polling CI; leaves the shared forge types and other forges to other files.
import { spawnSync } from "node:child_process";
import { byPriority, priorityOf } from "../issues/index.ts";

const priorityField = (labels: string[]) => {
  const priority = priorityOf(labels);
  return priority === undefined ? {} : { priority };
};
import { command, type Command } from "../process.ts";
import { type Config } from "../config/index.ts";
import { logTails } from "../logtail.ts";
import {
  closeWontfixFollowUps,
  createFindingIssue,
  type FindingIo,
} from "../tracker/index.ts";
import { readKey } from "../findings/index.ts";
import {
  type AdultHistory,
  type PlanChange,
  checkChanges,
  isPriorityLabel,
  priorityLabel,
  withBlockedBy,
  type Spec,
  type Tracker,
} from "../tracker/index.ts";
import type { Delivery, Forge, Polled } from "./index.ts";
import { validatePushRemote } from "./push-remote.ts";
import { errorText } from "./errors.ts";
import { fetchBase } from "./fetch.ts";
import { deliverRequest } from "./request.ts";
import { deliverPush, pollPush } from "./push.ts";
import { setupLabels, specChildren, toddlerLabels } from "./labels.ts";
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
    const findingIo: FindingIo = {
      existing: async (foundBy) =>
        (
          await this.list(
            `${this.project}/issues?state=all${foundBy ? `&labels=${encodeURIComponent(foundBy)}` : ""}&per_page=100`,
          )
        ).map((item: any) => ({
          number: item.iid,
          body: item.description,
          open: item.state !== "closed",
          wontfix: (item.labels ?? []).includes("wontfix"),
        })),
      create: async ({ title, body, labels }) =>
        (
          await this.api(`${this.project}/issues`, [
            "--method",
            "POST",
            "-f",
            `title=${title}`,
            "-f",
            `description=${body}`,
            "-f",
            `labels=${labels.join(",")}`,
          ])
        ).iid,
      // The follower is blocked by the blocker through GitLab's own link, as spec 3 blocks an issue.
      block: async (follower, blocker) => {
        const links = await this.list(
          `${this.project}/issues/${follower}/links?per_page=100`,
        );
        if (
          links.some(
            (item: any) =>
              item.link_type === "is_blocked_by" && item.iid === blocker,
          )
        )
          return;
        await this.api(`${this.project}/issues/${follower}/links`, [
          "--method",
          "POST",
          "-f",
          `target_project_id=${config.repository}`,
          "-f",
          `target_issue_iid=${blocker}`,
          "-f",
          "link_type=is_blocked_by",
        ]);
      },
      close: async (number) => {
        await this.api(`${this.project}/issues/${number}`, [
          "-X",
          "PUT",
          "-f",
          "state_event=close",
        ]);
      },
    };
    // Priority is a `priority:<n>` label; blockers are the body's "Blocked by:" line plus GitLab's own links. Nothing else is touched.
    // Every issue is fetched and the set checked before the first write.
    const applyChanges = async (changes: PlanChange[]) => {
      const fetched = new Map<number, any>();
      const nums = new Set(
        changes.flatMap((c) => [c.issue, ...(c.dependencies ?? [])]),
      );
      for (const n of nums) {
        try {
          fetched.set(n, await this.api(`${this.project}/issues/${n}`));
        } catch {
          // Unknown to the tracker: checkChanges rejects it.
        }
      }
      checkChanges(changes, (n) => {
        const item = fetched.get(n);
        if (!item) return false;
        return !changes.some((c) => c.issue === n) || item.state === "opened";
      });
      const links = new Map<number, any[]>();
      for (const c of changes)
        if (c.dependencies)
          links.set(
            c.issue,
            await this.list(
              `${this.project}/issues/${c.issue}/links?per_page=100`,
            ),
          );
      for (const c of changes) {
        const item = fetched.get(c.issue);
        const edit: string[] = [];
        if (c.priority !== undefined) {
          const old = (item.labels as string[]).filter(isPriorityLabel);
          if (old.length) edit.push("-f", `remove_labels=${old.join(",")}`);
          edit.push("-f", `add_labels=${priorityLabel(c.priority)}`);
        }
        if (c.dependencies)
          edit.push(
            "-f",
            `description=${withBlockedBy(item.description ?? "", c.dependencies)}`,
          );
        if (edit.length)
          await this.api(`${this.project}/issues/${c.issue}`, [
            "-X",
            "PUT",
            ...edit,
          ]);
        if (c.dependencies) {
          const want = new Set(c.dependencies);
          const have = links
            .get(c.issue)!
            .filter((l) => l.link_type === "is_blocked_by");
          // Only blockers the approval diff showed (the body line) may be removed; link-only blockers survive.
          const approved = new Set(
            (item.description ?? "")
              .split(/\r?\n/)
              .flatMap((line: string) => [
                ...(/^Blocked by:\s*(.*)$/i.exec(line)?.[1] ?? "").matchAll(
                  /#(\d+)/g,
                ),
              ])
              .map((ref: RegExpMatchArray) => Number(ref[1])),
          );
          for (const l of have.filter(
            (l) => approved.has(l.iid) && !want.has(l.iid),
          ))
            await this.api(
              `${this.project}/issues/${c.issue}/links/${l.issue_link_id}`,
              ["-X", "DELETE"],
            );
          for (const d of want)
            if (!have.some((l) => l.iid === d))
              await this.api(`${this.project}/issues/${c.issue}/links`, [
                "--method",
                "POST",
                "-f",
                `target_project_id=${config.repository}`,
                "-f",
                `target_issue_iid=${d}`,
                "-f",
                "link_type=is_blocked_by",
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
            ...priorityField(item.labels),
          }))
          .sort(byPriority),
      knownIssues: async () =>
        (await this.list(`${this.project}/issues?state=all&per_page=100`)).map(
          (item: any) => {
            const closed = item.state === "closed";
            return {
              number: item.iid,
              title: item.title,
              state: closed ? ("closed" as const) : ("open" as const),
              labels: item.labels,
              key: readKey(item.description),
              closedAt: item.closed_at ? Date.parse(item.closed_at) : undefined,
              wontfix: closed && item.labels.includes("wontfix"),
            };
          },
        ),
      writeRepair: async (number, repair) => {
        const fields = [
          ...(repair.body === undefined
            ? []
            : ["-f", `description=${repair.body}`]),
          ...(repair.addLabels?.length
            ? ["-f", `add_labels=${repair.addLabels.join(",")}`]
            : []),
        ];
        if (fields.length)
          await this.api(`${this.project}/issues/${number}`, [
            "-X",
            "PUT",
            ...fields,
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
      // Spec and blockers are the lines the issue body carries.
      lineage: async (issue) => {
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
  // With no request to say "Closes #N", landing by push closes the forge issue itself; none when the tracker is not the forge.
  // A job that already has a request (adopted before the switch to push) stays on the request path.
  private viaPush(job: { pr?: string; hold?: boolean }) {
    return this.config.landing === "push" && !job.pr && !job.hold;
  }
  closeIssue(issue: number) {
    return this.config.issues === "forge"
      ? () =>
          this.api(`${this.project}/issues/${issue}`, [
            "-X",
            "PUT",
            "-f",
            "state_event=close",
          ])
      : undefined;
  }
  deliver(input: Delivery) {
    const target = this.viaPush(input) ? input.base : input.branch;
    const push = () =>
      this.gitCommand(
        "git",
        ["push", this.config.remote, `${input.sha}:refs/heads/${target}`],
        { cwd: this.root },
      );
    return this.viaPush(input)
      ? deliverPush(push, input)
      : deliverRequest(
          this,
          push,
          this.config.landing !== "hold" && !input.hold,
          input,
        );
  }
  // The list finds the request; the open one is read again for its head pipeline, which the list leaves out.
  async poll(job: {
    branch: string;
    sha: string;
    base: string;
    pr?: string;
  }): Promise<Polled> {
    if (this.viaPush(job))
      return pollPush(this.gitCommand, this.root, this.config.remote, job);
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
          if (config.landing === "request" && config.mergeMethod === "rebase")
            throw new Error(
              "The rebase merge method is not supported on GitLab yet for requests",
            );
          if (config.landing === "request") {
            const option = project.squash_option;
            if (config.mergeMethod === "squash" && option === "never")
              throw new Error(
                "The squash merge method is not allowed: the project's squash option is never",
              );
            if (config.mergeMethod === "merge" && option === "always")
              throw new Error(
                "The merge merge method is not allowed: the project always squashes",
              );
          }
          return `${project.path_with_namespace}, base ${project.default_branch}, landing ${config.landing}`;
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
  async disableAutoMerge(url: string) {
    const iid = /\/merge_requests\/(\d+)/.exec(url)?.[1];
    if (!iid) throw new Error("Invalid GitLab merge request URL");
    const mr = await this.api(`${this.project}/merge_requests/${iid}`);
    if (mr.merge_when_pipeline_succeeds)
      await this.api(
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
    await this.api(`${this.project}/merge_requests/${iid}/merge`, [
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
