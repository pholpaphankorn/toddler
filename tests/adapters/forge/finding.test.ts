import { baseAt } from "../../tracker-base.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { GitHubForge } from "../../../src/adapters/forge/github.ts";
import { GitLabForge } from "../../../src/adapters/forge/gitlab.ts";
import { defaults, type Config } from "../../../src/domain/config/index.ts";
import { fingerprint } from "../../../src/adapters/tracker/forge-finding.ts";

const finding = {
  title: "Login   fails",
  steps: ["Open login", "Submit"],
  expected: "Signed in",
  actual: "Error",
  acceptance: ["Login works"],
};
const marker = `<!-- toddler-finding: ${fingerprint(finding)} -->`;

function fake(forge: "github" | "gitlab", failCreate = false) {
  const calls: string[][] = [];
  const stored: { number: number; body: string }[] = [];
  const run = async (_: string, args: string[] = []) => {
    calls.push(args);
    const post = args.includes("POST");
    if (!post)
      return forge === "github"
        ? JSON.stringify([stored.map((i) => ({ ...i }))])
        : stored
            .map((i) =>
              JSON.stringify([{ iid: i.number, description: i.body }]),
            )
            .join("\n");
    if (failCreate) throw new Error("boom");
    const field = (name: string) =>
      args.find((a) => a.startsWith(`${name}=`))!.slice(name.length + 1);
    const body = field(forge === "github" ? "body" : "description");
    stored.push({ number: stored.length + 7, body });
    return JSON.stringify({
      number: stored.length + 6,
      iid: stored.length + 6,
    });
  };
  const config = { ...defaults, forge, repository: "o/r" } as Config;
  const instance =
    forge === "github"
      ? new GitHubForge(".", config, async () => "", run)
      : new GitLabForge(".", config, async () => "", run);
  return { tracker: instance.tracker, calls };
}

for (const forge of ["github", "gitlab"] as const)
  for (const [label, expected] of [
    ["toddler", "toddler"],
    ["adult", "adult"],
  ] as const)
    test(`${forge}: a ${label} finding becomes one labelled issue with a marker`, async () => {
      const { tracker, calls } = fake(forge);
      const first = await tracker.writeFinding(
        finding,
        "testing",
        label,
        baseAt("main"),
      );
      const post = calls.filter((c) => c.includes("POST"));
      assert.equal(post.length, 1);
      const labels =
        forge === "github"
          ? post[0]
              .filter((a) => a.startsWith("labels[]="))
              .map((a) => a.slice(9))
          : post[0]
              .find((a) => a.startsWith("labels="))!
              .slice(7)
              .split(",");
      assert.deepEqual(labels, [expected, "found-by-testing"]);
      const body = post[0].find((a) =>
        a.startsWith(forge === "github" ? "body=" : "description="),
      )!;
      assert.ok(body.endsWith(marker));
      assert.equal(first.number, 7);
      // The same finding again files nothing new.
      assert.equal(
        (await tracker.writeFinding(finding, "testing", label, baseAt("main")))
          .number,
        7,
      );
      assert.equal(calls.filter((c) => c.includes("POST")).length, 1);
    });

test("a failed write throws and files nothing", async () => {
  const { tracker } = fake("github", true);
  await assert.rejects(
    tracker.writeFinding(finding, "testing", "toddler", baseAt("main")),
    /boom/,
  );
});

test("a regression creates a new issue and retries reuse it", async () => {
  const { tracker } = fake("github");
  assert.equal(
    (await tracker.writeFinding(finding, "testing", "toddler", baseAt("main")))
      .number,
    7,
  );
  const regression = { ...finding, regressionOf: 7 };
  assert.equal(
    (
      await tracker.writeFinding(
        regression,
        "testing",
        "toddler",
        baseAt("main"),
      )
    ).number,
    8,
  );
  assert.equal(
    (
      await tracker.writeFinding(
        regression,
        "testing",
        "toddler",
        baseAt("main"),
      )
    ).number,
    8,
  );
});

for (const forge of ["github", "gitlab"] as const)
  test(`${forge}: a custom adultLabel still writes the decision and a blocked follow-up`, async () => {
    const calls: string[][] = [];
    const stored: { number: number; body: string }[] = [];
    const run = async (_: string, args: string[] = []) => {
      calls.push(args);
      if (!args.includes("POST"))
        return forge === "github"
          ? JSON.stringify([stored.map((i) => ({ ...i }))])
          : stored
              .map((i) =>
                JSON.stringify([{ iid: i.number, description: i.body }]),
              )
              .join("\n");
      const f = args.find((a) =>
        a.startsWith(forge === "github" ? "body=" : "description="),
      );
      if (f === undefined) return "{}";
      stored.push({
        number: stored.length + 7,
        body: f.split("=").slice(1).join("="),
      });
      return JSON.stringify({
        number: stored.length + 6,
        iid: stored.length + 6,
      });
    };
    const config = {
      ...defaults,
      forge,
      repository: "g/sub/r",
      adultLabel: "needs-human",
    } as Config;
    const instance =
      forge === "github"
        ? new GitHubForge(".", config, async () => "", run)
        : new GitLabForge(".", config, async () => "", run);
    const out = await instance.tracker.writeFinding(
      {
        ...finding,
        decision: { question: "Q?", options: ["a", "b"], recommendation: "a" },
      },
      "testing",
      "adult",
      baseAt("main"),
    );
    assert.equal(out.number, 8);
    assert.match(stored[0]!.body, /## Options/);
    if (forge === "gitlab") {
      const link = calls.find((c) =>
        c.some((a) => a.startsWith("target_project_id=")),
      )!;
      assert.ok(link.includes("target_project_id=g/sub/r"));
    }
  });
