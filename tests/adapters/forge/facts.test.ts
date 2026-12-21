// Pins the facts each forge kind states, which replaced the forge-name comparisons in gitauth, the runner, the CLI and security. The values are the ones those comparisons gave before the move.
import test from "node:test";
import assert from "node:assert/strict";
import {
  forgeFacts,
  forgeTokenNames,
} from "../../../src/adapters/forge/index.ts";
import { forgeTokenVariables } from "../../../src/adapters/forge/index.ts";
import { advisoriesSupported } from "../../../src/orchestration/security/disclosure.ts";

test("GitHub's token is GH_TOKEN or GITHUB_TOKEN for git's user x-access-token and the gh CLI; only GitHub files advisories and reads the token's login", () => {
  const github = forgeFacts.github;
  assert.equal(github.cli, "gh");
  assert.deepEqual(github.tokenVariables, ["GH_TOKEN", "GITHUB_TOKEN"]);
  assert.equal(github.tokenUser, "x-access-token");
  assert.equal(github.local, false);
  assert.equal(github.advisories, true);
  assert.equal(github.tokenLogin, true);
  assert.equal(github.rateLimitApi, true);
  assert.equal(github.accountBudget, true);
  assert.equal(github.probeHost(), "github.com");
  assert.equal(advisoriesSupported("github"), true);
});

test("GitLab's token is GITLAB_TOKEN for git's user oauth2 and the glab CLI, with no advisories", () => {
  const gitlab = forgeFacts.gitlab;
  assert.equal(gitlab.cli, "glab");
  assert.deepEqual(gitlab.tokenVariables, ["GITLAB_TOKEN"]);
  assert.equal(gitlab.tokenUser, "oauth2");
  assert.equal(gitlab.local, false);
  assert.equal(gitlab.advisories, false);
  assert.equal(gitlab.tokenLogin, false);
  assert.equal(gitlab.rateLimitApi, false);
  assert.equal(gitlab.accountBudget, false);
  assert.equal(advisoriesSupported("gitlab"), false);
});

test("no forge is local and has no token, CLI or host", () => {
  const none = forgeFacts.none;
  assert.equal(none.local, true);
  assert.deepEqual(none.tokenVariables, []);
  assert.equal(none.cli, "");
  assert.equal(none.probeHost(), "");
  assert.equal(advisoriesSupported("none"), false);
});

test("every token name, with its _FILE form and the push helper, is blanked in each sandbox", () => {
  assert.deepEqual(forgeTokenNames(), [
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "GITLAB_TOKEN",
  ]);
  const blanked = forgeTokenVariables();
  for (const name of ["GH_TOKEN", "GITHUB_TOKEN", "GITLAB_TOKEN"]) {
    assert.ok(blanked.includes(name), name);
    assert.ok(blanked.includes(`${name}_FILE`), `${name}_FILE`);
  }
  assert.ok(blanked.includes("TODDLER_PUSH_TOKEN"));
});
