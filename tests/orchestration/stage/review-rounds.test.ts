import {
  fixture,
  config,
  issue,
  report,
  isolatedIssues,
} from "../../runner-fixture.ts";

import test from "node:test";
import assert from "node:assert/strict";

import "../../../src/adapters/providers/index.ts";

import { type Provider } from "../../../src/domain/config/index.ts";

test("changes requested runs a fix then another review before publishing", async () => {
  const { runner, events, fakeStage } = fixture();
  let reviews = 0;
  fakeStage.impl = async (_job, provider, role) => {
    events.push(["stage", provider, role]);
    return {
      sha: "reviewed",
      stdout:
        role === "review"
          ? report(++reviews === 1 ? "changes_requested" : "approved")
          : "done",
      verification: "",
    };
  };
  const issues = isolatedIssues(runner);
  await issues.work(issue(1), "main");
  await issues.land(issue(1));
  assert.equal(events.filter((event) => event[0] === "stage").length, 4);
  assert.equal(
    events.findIndex((event) => event[0] === "open") >
      events.findLastIndex((event) => event[0] === "stage"),
    true,
  );
});

test("review selection uses the review model while implementation remains available", async () => {
  const { runner, events, quotas } = fixture();
  quotas.available = ((name: Provider, model: string) =>
    !(
      name === "claude" && model === config.roles.review.models.claude
    )) as typeof quotas.available;
  await isolatedIssues(runner).work(issue(1), "main");
  assert.deepEqual(
    events.filter((event) => event[0] === "stage"),
    [
      ["stage", "codex", "implementation"],
      ["stage", "codex", "review"],
    ],
  );
});

test("a ranker that puts the implementer first has it review its own work", async () => {
  const { runner, events } = fixture(
    {},
    { ranker: ({ candidates }) => candidates.map((c) => c.provider) },
  );
  await isolatedIssues(runner).work(issue(1), "main");
  assert.deepEqual(
    events.filter((event) => event[0] === "stage"),
    [
      ["stage", "codex", "implementation"],
      ["stage", "codex", "review"],
    ],
  );
});

test("malformed review and changed reviewed SHA cannot push or open a PR", async () => {
  for (const changedSha of [false, true]) {
    const { runner, events, state, fakeStage } = fixture();
    fakeStage.impl = async (_job, _provider, role) => ({
      sha: "different",
      stdout: role === "review" && changedSha ? report() : "missing verdict",
      verification: "",
    });
    const issues = isolatedIssues(runner);
    await issues.work(issue(1), "main");
    await issues.land(issue(1));
    assert.ok(state.jobs[1].attention);
    assert.ok(!events.some((event) => event[0] === "open"));
    assert.ok(
      !events.some((event) => event[0] === "git" && event[1] === "push"),
    );
  }
});
