import { test } from "node:test";
import { baseAt, writeFindingFile } from "../../tracker-base.ts";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { landingRepo } from "../../landing-repo.ts";
import { command } from "../../../src/infrastructure/utils/index.ts";
import { FilesTracker } from "../../../src/adapters/tracker/index.ts";
import { GitHubForge } from "../../../src/adapters/forge/github.ts";
import { defaults, type Config } from "../../../src/domain/config/index.ts";
import {
  applyCaps,
  candidateFor,
  labelFinding,
  type Candidate,
  type Finding,
} from "../../../src/domain/findings/index.ts";
import { createFindingIssue } from "../../../src/adapters/tracker/forge-finding.ts";
import type { State } from "../../../src/domain/jobs/index.ts";

const decision = {
  question: "Delete the old cache directory?",
  options: ["Delete it", "Keep it"],
  recommendation: "Keep it",
};
const finding = {
  title: "Cache cleanup",
  steps: ["run clean"],
  expected: "cache handled",
  actual: "cache grows",
  acceptance: ["cache is handled"],
  fingerprint: { role: "testing", rule: "cache", file: "a.ts", symbol: "s" },
  decision,
};

test("files tracker: a decision issue and its blocked toddler follow-up read back", async () => {
  const repo = landingRepo();
  mkdirSync(join(repo.root, ".sandcastle/specs/3-other/issues"), {
    recursive: true,
  });
  writeFileSync(
    join(repo.root, ".sandcastle/specs/3-other/issues/41-x.md"),
    "---\ntitle: X\n---\n",
  );
  repo.git("add", ".");
  repo.git("commit", "-qm", "specs");
  const tracker = new FilesTracker(repo.root, command);
  const written = await writeFindingFile(
    tracker,
    finding,
    "testing",
    "adult",
    "main",
  );
  // The branch is named by the follow-up; a pending write of the same finding is not written twice.
  assert.equal(written.number, 43);
  await tracker.markFindingPending!(written.branch, true);
  assert.equal(
    (await writeFindingFile(tracker, finding, "testing", "adult", "main"))
      .branch,
    written.branch,
  );
  await tracker.markFindingPending!(written.branch, false);
  repo.git("checkout", "-q", written.branch);
  const files = repo
    .git("ls-files", ".sandcastle/specs/4-testing-findings/issues")
    .split("\n");
  assert.equal(files.length, 2);
  const text = (n: number) =>
    repo.git("show", `HEAD:${files.find((f) => f.includes(`/${n}-`))}`);
  const adult = text(42);
  assert.match(adult, /labels: \[adult, found-by-testing\]/);
  assert.match(adult, /## Question\n\nDelete the old cache directory\?/);
  assert.match(adult, /1\. Delete it\n2\. Keep it/);
  assert.match(adult, /## Recommendation\n\nKeep it/);
  const follow = text(43);
  assert.match(follow, /labels: \[toddler, found-by-testing\]/);
  assert.match(follow, /blocked_by: \[42\]/);

  const reader = new FilesTracker(repo.root, command);
  const picked = await reader.issues();
  assert.deepEqual(
    picked.map((i) => i.number),
    [43],
  );
  assert.equal(await reader.blocked(picked[0]!), true);

  // A person closes the decision as won't fix: the follow-up closes too.
  const file = files.find((f) => f.includes("/42-"))!;
  writeFileSync(
    join(repo.root, file),
    adult
      .replace("labels: [adult,", "labels: [adult, wontfix,")
      .replace("status: open", "status: closed"),
  );
  assert.deepEqual(await new FilesTracker(repo.root, command).issues(), []);
});

test("a closed decision's Decision section is a quoted line; an open one is not", () => {
  const body = (status: string) =>
    `---\nstatus: ${status}\n---\n## What to build\n\n<!-- toddler-decision -->\n\n## Question\n\nWhich?\n\n## Decision\n\nUse option 2.\n`;
  const f = (quote: string) =>
    ({
      title: "t",
      handsOn: false,
      adult: false,
      askBefore: "delete-important-data",
      fingerprint: { role: "r", rule: "x", file: "src/a.ts", symbol: "s" },
      expected: { path: ".sandcastle/specs/4-x/issues/42-d.md", quote },
    }) as unknown as Finding;
  const read = (status: string) => () => body(status);
  assert.deepEqual(labelFinding(f("Use option 2."), read("closed"), []), {
    label: "toddler",
    by: "quote",
  });
  assert.deepEqual(labelFinding(f("Which?"), read("closed"), []), {
    label: "ask",
  });
  assert.deepEqual(labelFinding(f("Use option 2."), read("open"), []), {
    label: "ask",
  });
});

test("a held decision holds its follow-up too", () => {
  const state: State = { repository: "r", jobs: {} };
  const two = (n: number): Candidate => ({
    labels: ["adult", "toddler"],
    finding: {
      title: `D${n}`,
      fingerprint: { role: "testing", rule: "r", file: "a", symbol: `s${n}` },
    } as unknown as Finding,
  });
  const limits = {
    issueCap: { count: 5, per: "day" as const },
    openIssueLimit: 10,
    adultIssueCap: { count: 1, per: "day" as const },
    adultOpenLimit: 10,
  };
  const now = new Date(2026, 11, 17, 12).getTime();
  const written = applyCaps(state, [two(1), two(2)], [], limits, now, "r1");
  assert.deepEqual(
    written.map((c) => c.finding.title),
    ["D1"],
  );
  assert.deepEqual(
    state.heldFindings!.map((c) => [c.finding.title, c.labels]),
    [["D2", ["adult", "toddler"]]],
  );
});

test("github: a decision issue and a blocked follow-up are created once; won't fix closes the follow-up", async () => {
  const calls: string[][] = [];
  const stored: {
    number: number;
    id: number;
    body: string;
    labels: { name: string }[];
    state: string;
    state_reason?: string;
  }[] = [];
  const edges: number[][] = [];
  const run = async (_: string, args: string[] = []) => {
    calls.push(args);
    const field = (name: string) =>
      args.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);
    if (args.includes("PATCH")) {
      const n = Number(
        args
          .find((a) => /issues\/\d+$/.test(a))!
          .split("/")
          .at(-1),
      );
      Object.assign(
        stored.find((i) => i.number === n)!,
        {
          state: field("state"),
          state_reason: field("state_reason"),
        },
      );
      return "{}";
    }
    if (args.includes("POST") && args.some((a) => a.endsWith("/issues"))) {
      const number = stored.length + 7;
      stored.push({
        number,
        id: number * 100,
        body: field("body")!,
        labels: args
          .filter((a) => a.startsWith("labels[]="))
          .map((a) => ({ name: a.slice(9) })),
        state: "open",
      });
      return JSON.stringify({ number });
    }
    if (args.includes("POST")) {
      const m = /issues\/(\d+)\/dependencies/.exec(args.at(-3) ?? "");
      const id = args.at(-1)?.split("=")[1];
      if (m) edges.push([Number(m[1]), Number(id) / 100]);
      return "{}";
    }
    if (args.at(-1)?.includes("/dependencies/blocked_by?"))
      return JSON.stringify(
        edges
          .filter((e) => args.at(-1)!.includes(`/issues/${e[0]}/`))
          .map((e) => ({ number: e[1] })),
      );
    const single = /issues\/(\d+)$/.exec(args.at(-1) ?? "");
    if (single)
      return JSON.stringify(stored.find((i) => i.number === Number(single[1])));
    return JSON.stringify([stored]);
  };
  const config = {
    ...defaults,
    forge: "github",
    repository: "o/r",
  } as Config;
  const { tracker } = new GitHubForge(".", config, async () => "", run);
  const first = await tracker.writeFinding(
    finding,
    "testing",
    "adult",
    baseAt("main"),
  );
  assert.equal(first.number, 8);
  // Read back: labels and the blocked_by edge.
  assert.deepEqual(
    stored.map((i) => i.labels.map((l) => l.name)),
    [
      ["adult", "found-by-testing"],
      ["toddler", "found-by-testing"],
    ],
  );
  assert.match(stored[0]!.body, /## Options\n\n1\. Delete it\n2\. Keep it/);
  const edge = calls.find((c) =>
    c.some((a) => a.endsWith("/8/dependencies/blocked_by")),
  )!;
  assert.ok(edge.includes("issue_id=700"));
  // Again: nothing new.
  assert.deepEqual(
    await tracker.writeFinding(finding, "testing", "adult", baseAt("main")),
    first,
  );
  assert.equal(stored.length, 2);
  // The person closes the decision as won't fix.
  stored[0]!.state = "closed";
  stored[0]!.state_reason = "not_planned";
  assert.deepEqual(await tracker.closeWontfixFollowUps!("testing"), [8]);
  assert.equal(stored[1]!.state, "closed");
});

test("an ask finding goes through labelFinding and applyCaps as a pair, and is written as decision plus follow-up", async () => {
  const ask = {
    ...finding,
    askBefore: "delete-important-data",
    adult: false,
    handsOn: false,
    expected: { path: "none.md", quote: "nope" },
  } as unknown as Finding;
  const labelled = labelFinding(ask, () => undefined, []);
  assert.equal(labelled.label, "ask");
  const candidate = candidateFor(ask, labelled);
  assert.deepEqual(candidate.labels, ["adult", "toddler"]);
  const state: State = { repository: "r", jobs: {} };
  const limits = {
    issueCap: { count: 5, per: "day" as const },
    openIssueLimit: 10,
    adultIssueCap: { count: 5, per: "day" as const },
    adultOpenLimit: 10,
  };
  const [admitted] = applyCaps(
    state,
    [candidate],
    [],
    limits,
    Date.now(),
    "r1",
  );
  assert.deepEqual(
    state.filedFindings!.map((f) => f.label),
    ["adult", "toddler"],
  );
  const items: { number: number; body: string; labels: string[] }[] = [];
  const io = {
    existing: async () => items,
    create: async (i: { body: string; labels: string[] }) => {
      items.push({ number: items.length + 1, ...i });
      return items.length;
    },
    block: async () => {},
  };
  const made = await createFindingIssue(
    { ...admitted!.finding, expected: "nope" } as never,
    "testing",
    admitted!.labels[0]!,
    io,
  );
  assert.deepEqual(made, { number: 1, followUp: 2 });
  assert.match(items[0]!.body, /## Options/);
  assert.deepEqual(items[1]!.labels, ["toddler", "found-by-testing"]);
  // An ask finding with no decision is refused; a toddler label never writes a decision issue.
  assert.throws(() =>
    candidateFor({ ...ask, decision: undefined }, { label: "ask" }),
  );
  const plain = candidateFor(ask, { label: "toddler", by: "decision" });
  assert.equal(plain.finding.decision, undefined);
  const before = items.length;
  await createFindingIssue(
    { ...ask, title: "other", expected: "nope" } as never,
    "testing",
    "toddler",
    io,
  );
  assert.equal(items.length, before + 1);
});

test("a block call that fails once is retried: the follow-up still gets linked", async () => {
  const items: { number: number; body: string; open: boolean }[] = [];
  const links: number[][] = [];
  let failBlock = true;
  const io = {
    existing: async () => items,
    create: async (i: { body: string }) => {
      items.push({ number: items.length + 1, body: i.body, open: true });
      return items.length;
    },
    block: async (f: number, b: number) => {
      if (failBlock) {
        failBlock = false;
        throw new Error("rate limited");
      }
      links.push([f, b]);
    },
  };
  await assert.rejects(createFindingIssue(finding, "testing", "adult", io));
  assert.equal(links.length, 0);
  const out = await createFindingIssue(finding, "testing", "adult", io);
  assert.deepEqual(out, { number: 1, followUp: 2 });
  assert.deepEqual(links, [[2, 1]]);
  assert.equal(items.length, 2);
});
