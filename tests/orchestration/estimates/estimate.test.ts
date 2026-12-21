import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Timing } from "../../../src/domain/timing/history.ts";
import {
  estimateIssue,
  type EstimateDeps,
} from "../../../src/orchestration/estimates/estimate.ts";
import { config, fake, issue } from "../../runner-fixture.ts";

// Intent: the estimate made when a run picks an issue keeps its rules while it moves out of the issue pipeline
// (spec 24, item 6). These two rules had no test: breaking either one left the whole suite passing.

// A run with quota for the scoring model and an agent that answers with a score. `held` lists the models held now;
// `asked` is each agent call, with its commit and what was held as it ran.
function estimating(t: { after(fn: () => void): void }) {
  const dir = mkdtempSync(join(tmpdir(), "toddler-estimate-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const timing = new Timing(join(dir, "timing.jsonl"), () => 0);
  const picked = issue(1);
  timing.record("picked", picked.number, {
    issueText: `${picked.title}\n${picked.body}`,
  });
  const held: string[] = [];
  const asked: { sha: string; held: string[] }[] = [];
  const deps: EstimateDeps = {
    config,
    scheduler: fake({
      quotas: { available: () => true },
      reserve: (provider: string, model: string) => {
        const name = `${provider} ${model}`;
        held.push(name);
        return {
          provider,
          model,
          signal: new AbortController().signal,
          release: () => void held.splice(held.indexOf(name), 1),
        };
      },
    }),
    stages: {
      score: async (sha) => {
        asked.push({ sha, held: [...held] });
        return JSON.stringify({
          similar: [],
          taskType: "fix",
          complexity: 1,
          expectedFiles: 1,
          expectedLines: 2,
          openQuestions: 0,
          riskyAreas: [],
        });
      },
    },
    stopping: new AbortController().signal,
  };
  return { deps, timing, picked, held, asked };
}

test("the scoring model is held while the agent scores the issue and given back after", async (t) => {
  const { deps, timing, picked, held, asked } = estimating(t);
  await estimateIssue(deps, timing, picked, "base-sha");
  assert.deepEqual(
    asked.map((ask) => ask.held),
    [["codex gpt-5.1-codex-mini"]],
  );
  assert.deepEqual(held, []);
});

test("the agent scores the issue at the commit the issue starts from", async (t) => {
  const { deps, timing, picked, asked } = estimating(t);
  await estimateIssue(deps, timing, picked, "base-sha");
  assert.deepEqual(
    asked.map((ask) => ask.sha),
    ["base-sha"],
  );
});
