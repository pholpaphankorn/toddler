// Owns the GitHub tracker: issues, native blockers and sub-issues, history and the plan's writes through the GitHub API; leaves the shared tracker parts to forge-tracker.ts and the forge's requests to the forge class.
import { byPriority } from "../../domain/issues/index.ts";
import {
  type AdultHistory,
  type FindingIo,
  type PlanChange,
  checkChanges,
  isPriorityLabel,
  priorityLabel,
  type Tracker,
} from "../tracker/index.ts";
import { readKey } from "../../domain/findings/index.ts";
import { type Config } from "../../domain/config/index.ts";
import { priorityField } from "./labels.ts";
import { sharedTrackerParts } from "./forge-tracker.ts";

type Gh = (args: string[]) => Promise<string>;

export function githubTracker(config: Config, gh: Gh): Tracker {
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
  return {
    ...sharedTrackerParts(config, findingIo),
    writePlan: async (changes: PlanChange[]) => {
      await applyChanges(changes);
      return "applied" as const;
    },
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
        .map(({ number, title, body, labels, assignees }) => ({
          number,
          title,
          body,
          labels: labels.map((label) => label.name),
          assignees: (assignees ?? []).map((who) => who.login),
          ...priorityField(labels.map((label) => label.name)),
        }))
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
      if (result.errors?.length) throw new Error(JSON.stringify(result.errors));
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
