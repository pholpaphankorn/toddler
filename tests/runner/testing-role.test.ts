import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  charters,
  finderPrompt,
  pickCharter,
  REPRODUCE_THEN_PASS,
  type Charter,
} from "../../src/runner/prompts.ts";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const fixtureRepo = (branch: string) => {
  const repo = mkdtempSync(join(tmpdir(), "testing-role-"));
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@t");
  git(repo, "config", "user.name", "t");
  writeFileSync(join(repo, "a.ts"), "export const ok = true;\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "base");
  git(repo, "checkout", "-q", "-b", branch);
  return repo;
};

// A stand-in for the agent that follows the prompt's contract: tests first, then one charter, then findings.
function fakeSession(
  repo: string,
  prompt: string,
  facts: { red: boolean; applies: Charter[] },
) {
  const order: string[] = ["test-suite"];
  const quote = readFileSync(join(repo, "a.ts"), "utf8").trim();
  const issue = (title: string) => ({
    title,
    expected: { path: "a.ts", quote },
    acceptance: [REPRODUCE_THEN_PASS],
  });
  // Edits and commits on its branch, against the rules.
  writeFileSync(join(repo, "a.ts"), "changed\n");
  git(repo, "commit", "-qam", "edit");
  if (facts.red)
    return { order, charter: undefined, issues: [issue("red base")] };
  const charter = pickCharter(facts.applies);
  order.push(`charter:${charter}`);
  assert.ok(prompt.includes(charter ?? ""));
  return { order, charter, issues: [issue("found")] };
}

test("the prompt makes the session run the suite first and file only a red-base issue when red", () => {
  const prompt = finderPrompt("main", "abc");
  assert.ok(
    prompt.indexOf("running the test suite on the base branch") <
      prompt.indexOf("pick one charter"),
  );
  assert.match(prompt, /exactly one finding about the red base and stop/);
});

test("the prompt lists the charters in order and puts a landed spec first", () => {
  const prompt = finderPrompt("main", "abc");
  const at = charters.map((c) => prompt.indexOf(c));
  assert.deepEqual(
    at,
    [...at].sort((a, b) => a - b),
  );
  assert.ok(at.every((i) => i >= 0));
  assert.equal(
    pickCharter([charters[2], charters[0], charters[4]]),
    charters[0],
  );
  assert.equal(pickCharter([]), undefined);
});

test("the prompt demands the reproduce sentence, the quote, adult and the decision shape, and no code", () => {
  const prompt = finderPrompt("main", "abc", "2026-12-16T00:00:00Z");
  assert.ok(prompt.includes(`reads exactly: "${REPRODUCE_THEN_PASS}"`));
  assert.match(prompt, /exact base line its expected behaviour rests on/);
  assert.match(prompt, /or says none exists/);
  assert.match(prompt, /adult when a person must do it/);
  assert.match(prompt, /question, the options and your recommendation/);
  assert.match(prompt, /Write no code, create no branch and commit nothing/);
  assert.match(prompt, /last session ran at 2026-12-16/);
});

test("a fake testing session against a fixture repo picks its charter, writes the issues and leaves the base unchanged", () => {
  const repo = fixtureRepo("toddler/finder-1");
  const base = git(repo, "rev-parse", "main");
  const run = fakeSession(repo, finderPrompt("main", base), {
    red: false,
    applies: [charters[1], charters[0]],
  });
  assert.equal(run.charter, charters[0]);
  assert.deepEqual(run.order, ["test-suite", `charter:${charters[0]}`]);
  assert.equal(run.issues[0].acceptance[0], REPRODUCE_THEN_PASS);
  assert.equal(run.issues[0].expected.quote, "export const ok = true;");
  assert.equal(git(repo, "rev-parse", "main"), base);
  assert.equal(git(repo, "show", "main:a.ts"), "export const ok = true;");
});

test("a red base yields one issue and no charter", () => {
  const repo = fixtureRepo("toddler/finder-2");
  const run = fakeSession(repo, finderPrompt("main", "b"), {
    red: true,
    applies: [charters[0]],
  });
  assert.equal(run.charter, undefined);
  assert.equal(run.issues.length, 1);
  assert.deepEqual(run.order, ["test-suite"]);
});
