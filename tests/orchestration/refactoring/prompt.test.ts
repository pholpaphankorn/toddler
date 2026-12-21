import test from "node:test";
import assert from "node:assert/strict";
import { refactoringPrompt } from "../../../src/orchestration/refactoring/index.ts";
import { checkFindings } from "../../../src/domain/findings/index.ts";

const spots = [
  { file: "src/stage/index.ts", commits: 41, churn: 903, size: 812 },
  { file: "src/timing/score.ts", commits: 12, churn: 240, size: 301 },
];
const sha = "b".repeat(40);

// Spec 20, the refactoring role: a read-only finder whose reply the host's findings parser reads, working from the host's hotspots.
test("the refactoring prompt asks for the findings block the parser reads", () => {
  const prompt = refactoringPrompt("main", sha, spots);
  const tag = /<(sandcastle-findings)>\{"findings":\[\.\.\.\]\}/.exec(
    prompt,
  )?.[1];
  assert.ok(tag, "the prompt names the findings block");
  assert.deepEqual(
    checkFindings(`Done.\n<${tag}>{"findings":[]}</${tag}>`, {} as never),
    [],
  );
  assert.match(prompt, /kind "refactoring" and fingerprint role "refactoring"/);
  assert.match(prompt, /"repro" shell command that exits non-zero/);
});

test("the refactoring prompt carries the base and every hotspot it was given", () => {
  const prompt = refactoringPrompt("main", sha, spots);
  assert.ok(prompt.includes(`Review \`${sha}\` (\`main\`).`));
  assert.ok(
    prompt.includes(
      "- src/stage/index.ts: 41 commits, 903 lines changed, 812 lines now",
    ),
  );
  assert.ok(
    prompt.includes(
      "- src/timing/score.ts: 12 commits, 240 lines changed, 301 lines now",
    ),
  );
  assert.match(prompt, /read-only finder\. .*Never edit files/);
});
