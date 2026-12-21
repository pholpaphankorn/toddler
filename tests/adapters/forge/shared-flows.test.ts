import { test } from "node:test";
import assert from "node:assert/strict";
import { GitHubForge } from "../../../src/adapters/forge/github.ts";
import { GitLabForge } from "../../../src/adapters/forge/gitlab.ts";
import { defaults, type Config } from "../../../src/domain/config/index.ts";
import { type Issue } from "../../../src/domain/issues/index.ts";
import { type Command } from "../../../src/infrastructure/utils/index.ts";

// The flows GitHub and GitLab share (their tracker shell, the won't-fix close, the doctor checks and the priority field) are pinned on both forges here.
type Kind = "github" | "gitlab";
const KINDS: Kind[] = ["github", "gitlab"];

const configFor = (kind: Kind) =>
  ({ ...defaults, forge: kind, repository: "o/r", issues: "forge" }) as Config;

const forgeFor = (kind: Kind, run: Command) =>
  kind === "github"
    ? new GitHubForge(".", configFor(kind), async () => "", run)
    : new GitLabForge(".", configFor(kind), async () => "", run);

// GitHub answers a listing as one array; GitLab answers one array per line of its paginated output.
const listing = (kind: Kind, items: unknown[]) =>
  kind === "github"
    ? JSON.stringify([items])
    : items.map((item) => JSON.stringify([item])).join("\n");

for (const kind of KINDS)
  test(`${kind}: issues list the planned one first and leave priority off an unplanned one`, async () => {
    const items =
      kind === "github"
        ? [
            {
              number: 6,
              title: "unplanned",
              body: "b",
              labels: [{ name: "toddler" }],
              assignees: [],
            },
            {
              number: 5,
              title: "planned",
              body: "b",
              labels: [{ name: "toddler" }, { name: "priority:2" }],
              assignees: [],
            },
          ]
        : [
            {
              iid: 6,
              title: "unplanned",
              description: "b",
              labels: ["toddler"],
              assignees: [],
            },
            {
              iid: 5,
              title: "planned",
              description: "b",
              labels: ["toddler", "priority:2"],
              assignees: [],
            },
          ];
    const { tracker } = forgeFor(kind, async () => listing(kind, items));
    assert.deepEqual(await tracker.issues(), [
      {
        number: 5,
        title: "planned",
        body: "b",
        labels: ["toddler", "priority:2"],
        assignees: [],
        priority: 2,
      },
      {
        number: 6,
        title: "unplanned",
        body: "b",
        labels: ["toddler"],
        assignees: [],
      },
    ]);
  });

for (const kind of KINDS)
  test(`${kind}: the tracker names requests and branches the same way and its no-op answers are empty`, async () => {
    const { tracker } = forgeFor(kind, async () => "");
    assert.deepEqual(tracker.requestReference({ number: 9 } as Issue), {
      ref: "#9",
      closes: "Closes #9\n\n",
    });
    assert.equal(tracker.branch(9), "toddler/issue-9");
    assert.deepEqual(await tracker.drafts(), []);
    assert.equal(await tracker.discardFinding("toddler/issue-9"), undefined);
    assert.equal(await tracker.close(9, "abc"), undefined);
  });

for (const kind of KINDS)
  test(`${kind}: closing a decision as won't fix closes its follow-up and no other issue`, async () => {
    // Issue 7 is the decision a person closed as won't fix; 8 follows it; 9 follows nothing.
    const stored = [
      {
        number: 7,
        body: "Decision",
        open: false,
        reason: "not_planned",
        labels: ["adult", "found-by-testing", "wontfix"],
      },
      {
        number: 8,
        body: "<!-- toddler-follow-up: #7 -->",
        open: true,
        reason: null,
        labels: ["toddler", "found-by-testing"],
      },
      {
        number: 9,
        body: "unrelated",
        open: true,
        reason: null,
        labels: ["toddler", "found-by-testing"],
      },
    ];
    const closed: number[] = [];
    const run = async (_: string, args: string[] = []) => {
      const closing = kind === "github" ? "PATCH" : "PUT";
      if (args.includes(closing)) {
        const url = args.find((arg) => /issues\/\d+$/.test(arg)) ?? "";
        closed.push(Number(/(\d+)$/.exec(url)![1]));
        return "{}";
      }
      const shaped =
        kind === "github"
          ? stored.map((item) => ({
              number: item.number,
              body: item.body,
              state: item.open ? "open" : "closed",
              state_reason: item.reason,
              labels: item.labels.map((name) => ({ name })),
            }))
          : stored.map((item) => ({
              iid: item.number,
              description: item.body,
              state: item.open ? "opened" : "closed",
              labels: item.labels,
            }));
      return listing(kind, shaped);
    };
    const { tracker } = forgeFor(kind, run);
    assert.deepEqual(await tracker.closeWontfixFollowUps!("testing"), [8]);
    assert.deepEqual(closed, [8]);
  });

for (const kind of KINDS)
  test(`${kind}: with issues on the forge, doctor checks the repository, the issue label, spec children and each toddler label`, () => {
    const config = configFor(kind);
    const names = forgeFor(kind, async () => "")
      .doctorChecks(config)
      .map(([name]) => name);
    assert.deepEqual(names.slice(0, 3), [
      kind === "github" ? "GitHub" : "GitLab",
      "Issue label",
      "Spec children",
    ]);
    assert.deepEqual(names.slice(3), [
      "Label parallel-safe",
      "Label adult",
      "Label blocked",
      "Label on-hold",
    ]);
  });
