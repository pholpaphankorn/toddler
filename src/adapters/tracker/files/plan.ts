// Owns the host's commit of an approved plan: priority and blocker frontmatter on open issue files, nothing else. Leaves the checks on a change set to plan-apply.ts.
import { existsSync } from "node:fs";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Command } from "../../../infrastructure/utils/index.ts";
import { checkChanges, type PlanChange } from "../plan-apply.ts";
import type { BaseOf, Commit } from "../index.ts";
import { commitSpecs, gitIn, inWorktree } from "./commit.ts";
import { editFrontmatter } from "./frontmatter.ts";
import { ISSUE_FILE } from "./source.ts";
import { localIssue } from "./issue-file.ts";

// The host's commit on `base` that sets `priority` and `blocked_by` frontmatter in open issue files and nothing else.
// Issues are checked against `base`, the ref the run reads, and the set is rewritten in memory before any write; the
// working checkout is never touched. The commit is held by `toddler/plan-<sha>`; the caller lands the branch.
export async function writePlan(
  host: { root: string; git: Command },
  changes: PlanChange[],
  base: BaseOf,
): Promise<Commit> {
  const { ref } = await base();
  return inWorktree(
    host.root,
    host.git,
    ref,
    "toddler-plan-",
    async (directory) => {
      const dir = join(directory, ".sandcastle/specs");
      const names = existsSync(dir)
        ? await readdir(dir, { recursive: true })
        : [];
      const found = new Map<
        number,
        { path: string; text: string; closed: boolean }
      >();
      for (const name of names) {
        if (!ISSUE_FILE.test(name)) continue;
        const path = join(dir, name);
        const text = await readFile(path, "utf8");
        const issue = localIssue(name, text);
        found.set(issue.number, { path, text, closed: issue.closed });
      }
      // Only an issue being changed must be open; a blocker may be closed.
      checkChanges(
        changes,
        (n) =>
          found.has(n) &&
          (!changes.some((c) => c.issue === n) || !found.get(n)!.closed),
      );
      const writes = changes.map((c) => {
        const file = found.get(c.issue)!;
        const set: [string, string][] = [];
        if (c.dependencies)
          set.push([
            "blocked_by",
            `[${[...new Set(c.dependencies)].join(", ")}]`,
          ]);
        if (c.priority !== undefined)
          set.push(["priority", String(c.priority)]);
        return [file.path, editFrontmatter(file.text, set)] as const;
      });
      for (const [path, text] of writes) await writeFile(path, text);
      const sha = await commitSpecs(
        host.git,
        directory,
        "Apply approved planning changes",
      );
      const branch = `toddler/plan-${sha.slice(0, 12)}`;
      await gitIn(host.git, host.root)(
        "update-ref",
        `refs/heads/${branch}`,
        sha,
      );
      return { branch, sha };
    },
  );
}
