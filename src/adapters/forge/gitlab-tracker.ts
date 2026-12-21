// Owns the GitLab tracker: issues, the blocker and spec lines in each body, links, history and the plan's writes through glab; leaves the shared tracker parts to forge-tracker.ts and the forge's requests to the forge class.
import { byPriority } from "../../domain/issues/index.ts";
import { type Config } from "../../domain/config/index.ts";
import { readKey } from "../../domain/findings/index.ts";
import {
  type AdultHistory,
  type FindingIo,
  type PlanChange,
  type Spec,
  checkChanges,
  isPriorityLabel,
  priorityLabel,
  withBlockedBy,
  type Tracker,
} from "../tracker/index.ts";
import { errorText } from "./errors.ts";
import { priorityField } from "./labels.ts";
import { sharedTrackerParts } from "./forge-tracker.ts";
import { type GitLab, gitlabProject } from "./gitlab-api.ts";
import {
  blockedByLines,
  bodyLines,
  isBlockerList,
  refDigits,
  specLines,
  specNumbers,
  specRef,
} from "./gitlab-body.ts";
import {
  type GitLabIssue,
  type GitLabLabel,
  type GitLabLink,
  type GitLabNote,
} from "./gitlab-payloads.ts";

export function gitlabTracker(config: Config, glab: GitLab): Tracker {
  const project = gitlabProject(config);
  const findingIo: FindingIo = {
    existing: async (foundBy) =>
      (
        await glab.list<GitLabIssue>(
          `${project}/issues?state=all${foundBy ? `&labels=${encodeURIComponent(foundBy)}` : ""}&per_page=100`,
        )
      ).map((item) => ({
        number: item.iid,
        body: item.description,
        open: item.state !== "closed",
        wontfix: (item.labels ?? []).includes("wontfix"),
      })),
    create: async ({ title, body, labels }) =>
      (
        await glab.api<GitLabIssue>(`${project}/issues`, [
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
      const links = await glab.list<GitLabLink>(
        `${project}/issues/${follower}/links?per_page=100`,
      );
      if (
        links.some(
          (item) => item.link_type === "is_blocked_by" && item.iid === blocker,
        )
      )
        return;
      await glab.api(`${project}/issues/${follower}/links`, [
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
      await glab.api(`${project}/issues/${number}`, [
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
    const fetched = new Map<number, GitLabIssue>();
    const nums = new Set(
      changes.flatMap((c) => [c.issue, ...(c.dependencies ?? [])]),
    );
    for (const n of nums) {
      try {
        fetched.set(n, await glab.api<GitLabIssue>(`${project}/issues/${n}`));
      } catch {
        // Unknown to the tracker: checkChanges rejects it.
      }
    }
    checkChanges(changes, (n) => {
      const item = fetched.get(n);
      if (!item) return false;
      return !changes.some((c) => c.issue === n) || item.state === "opened";
    });
    const links = new Map<number, GitLabLink[]>();
    for (const c of changes)
      if (c.dependencies)
        links.set(
          c.issue,
          await glab.list<GitLabLink>(
            `${project}/issues/${c.issue}/links?per_page=100`,
          ),
        );
    for (const c of changes) {
      const item = fetched.get(c.issue)!;
      const edit: string[] = [];
      if (c.priority !== undefined) {
        const old = item.labels.filter(isPriorityLabel);
        if (old.length) edit.push("-f", `remove_labels=${old.join(",")}`);
        edit.push("-f", `add_labels=${priorityLabel(c.priority)}`);
      }
      if (c.dependencies)
        edit.push(
          "-f",
          `description=${withBlockedBy(item.description ?? "", c.dependencies)}`,
        );
      if (edit.length)
        await glab.api(`${project}/issues/${c.issue}`, ["-X", "PUT", ...edit]);
      if (c.dependencies) {
        const want = new Set(c.dependencies);
        const have = links
          .get(c.issue)!
          .filter((l) => l.link_type === "is_blocked_by");
        // Only blockers the approval diff showed (the body line) may be removed; link-only blockers survive.
        const approved = new Set(
          blockedByLines(item.description).flatMap(({ refs }) =>
            refDigits(refs).map(Number),
          ),
        );
        for (const l of have.filter(
          (l) => approved.has(l.iid) && !want.has(l.iid),
        ))
          await glab.api(
            `${project}/issues/${c.issue}/links/${l.issue_link_id}`,
            ["-X", "DELETE"],
          );
        for (const d of want)
          if (!have.some((l) => l.iid === d))
            await glab.api(`${project}/issues/${c.issue}/links`, [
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
  return {
    ...sharedTrackerParts(config, findingIo),
    writePlan: async (changes: PlanChange[]) => {
      await applyChanges(changes);
      return "applied" as const;
    },
    issues: async () =>
      (
        await glab.list<GitLabIssue>(
          `${project}/issues?state=opened&labels=${encodeURIComponent(config.issueLabel)}&per_page=100`,
        )
      )
        .filter((item) => item.labels.includes(config.issueLabel))
        .map((item) => ({
          number: item.iid,
          title: item.title,
          body: item.description,
          labels: item.labels,
          assignees: (item.assignees ?? []).map((who) => who.username),
          ...priorityField(item.labels),
        }))
        .sort(byPriority),
    knownIssues: async () =>
      (
        await glab.list<GitLabIssue>(`${project}/issues?state=all&per_page=100`)
      ).map((item) => {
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
      }),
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
        await glab.api(`${project}/issues/${number}`, ["-X", "PUT", ...fields]);
      for (const blocker of repair.blockedBy ?? [])
        await findingIo.block!(number, blocker);
      return "applied" as const;
    },
    // Spec and blockers are the lines the issue body carries.
    lineage: async (issue) => ({
      spec: specNumbers(issue.body)[0],
      blockers: blockedByLines(issue.body).flatMap(({ refs }) =>
        refDigits(refs).map(Number),
      ),
    }),
    // The tracker's own times: created, closed and the first assignment.
    adultHistory: async (label, recorded) => {
      const items = await glab.list<GitLabIssue>(
        `${project}/issues?state=all&labels=${encodeURIComponent(label)}&per_page=100`,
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
          const notes = await glab.list<GitLabNote>(
            `${project}/issues/${item.iid}/notes?sort=asc&per_page=100`,
          );
          const first = notes.find(
            (note) => note.system && /^assigned to /i.test(note.body),
          );
          if (first) entry.assigned = Date.parse(first.created_at);
        }
        found.push(entry);
      }
      return found;
    },
    blocked: async (issue) => {
      const links = await glab.list<GitLabLink>(
        `${project}/issues/${issue.number}/links?per_page=100`,
      );
      if (
        links.some(
          (item) =>
            item.link_type === "is_blocked_by" && item.state === "opened",
        )
      )
        return true;
      for (const { line, refs } of blockedByLines(issue.body)) {
        if (!isBlockerList(refs)) {
          console.error(
            `[issue #${issue.number}] unresolvable blocker: ${line}`,
          );
          return true;
        }
        for (const ref of refDigits(refs)) {
          let blocker;
          try {
            blocker = await glab.api<GitLabIssue>(`${project}/issues/${ref}`);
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
        await glab.list<GitLabNote>(
          `${project}/issues/${issue.number}/notes?per_page=100`,
        )
      ).map((item) => item.body),
    spec: async (id) => {
      const spec = await glab.api<GitLabIssue>(`${project}/issues/${id}`);
      const items = await glab.list<GitLabIssue>(
        `${project}/issues?scope=all&per_page=100`,
      );
      const issues: Spec["issues"] = [];
      for (const item of items) {
        const lines = specLines(item.description);
        if (!lines.some((line) => specRef(line) === String(id))) continue;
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
