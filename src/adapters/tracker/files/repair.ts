// Owns the host's format-only repair of one issue file: labels and blockers added, the body replaced when given. Leaves the choice of repair to the planning gate.
import { readdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Command } from "../../../infrastructure/utils/index.ts";
import type { BaseOf, Commit } from "../index.ts";
import { commitSpecs, gitIn, inWorktree } from "./commit.ts";
import { editFrontmatter } from "./frontmatter.ts";
import { localIssue } from "./issue-file.ts";

// The host's commit on `base` that applies a format-only repair, in a throwaway worktree, so the user's checkout is untouched
// and the repair is read from the base like every other issue: adds labels and blockers to the frontmatter, replaces the body;
// every other line is kept as it is. Held by the branch `toddler/repair-<number>`; undefined when nothing changes.
export async function writeRepair(
  host: { root: string; git: Command },
  number: number,
  repair: { body?: string; addLabels?: string[]; blockedBy?: number[] },
  base: BaseOf,
): Promise<Commit | undefined> {
  const { ref } = await base();
  return inWorktree(
    host.root,
    host.git,
    ref,
    "toddler-repair-",
    async (directory) => {
      const specs = join(directory, ".sandcastle/specs");
      const names = existsSync(specs)
        ? await readdir(specs, { recursive: true })
        : [];
      const file = names.find(
        (n) =>
          Number(/^\d+-[^/]+\/issues\/(\d+)[^/]*\.md$/.exec(n)?.[1]) === number,
      );
      if (!file) throw new Error(`no issue file for issue ${number}`);
      const path = join(specs, file);
      const text = await readFile(path, "utf8");
      const found = localIssue(file, text);
      if (found.closed) throw new Error(`issue ${number} is closed`);
      const set: [string, string][] = [];
      const labels = [
        ...new Set([...found.labels, ...(repair.addLabels ?? [])]),
      ];
      if (labels.length > found.labels.length)
        set.push(["labels", `[${labels.join(", ")}]`]);
      const blockers = [
        ...new Set([...found.blockedBy, ...(repair.blockedBy ?? [])]),
      ];
      if (blockers.length > found.blockedBy.length)
        set.push(["blocked_by", `[${blockers.join(", ")}]`]);
      const next = editFrontmatter(text, set, repair.body);
      if (next === text) return undefined;
      await writeFile(path, next);
      const sha = await commitSpecs(
        host.git,
        directory,
        `Repair format of local issue ${number}`,
      );
      const branch = `toddler/repair-${number}`;
      await gitIn(host.git, host.root)(
        "update-ref",
        `refs/heads/${branch}`,
        sha,
      );
      return { branch, sha };
    },
  );
}
