// Owns closing an issue file: the host's commit on the reviewed SHA that sets `status: closed`, and the checks that refuse a path that is not a real file. Leaves the frontmatter edit to frontmatter.ts.
import { existsSync } from "node:fs";
import { lstat, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Command } from "../../../infrastructure/utils/index.ts";
import { CloseRefused } from "../index.ts";
import { commitSpecs, inWorktree } from "./commit.ts";
import { editFrontmatter } from "./frontmatter.ts";
import { localIssue } from "./issue-file.ts";

// The host's commit on reviewedSha that sets the issue file to closed, in a throwaway worktree; undefined when it already is.
export async function closeIssue(
  host: { root: string; git: Command },
  number: number,
  reviewedSha: string,
): Promise<string | undefined> {
  return inWorktree(
    host.root,
    host.git,
    reviewedSha,
    "toddler-close-",
    async (directory) => {
      const closing = await closeIssueFile(directory, number).catch((error) => {
        if ((error as NodeJS.ErrnoException)?.code === "ENOSPC") throw error;
        throw error instanceof CloseRefused
          ? error
          : new CloseRefused((error as Error).message);
      });
      if (!closing) return undefined;
      return await commitSpecs(
        host.git,
        directory,
        `Close local issue ${number}`,
      );
    },
  );
}

// Sets `status: closed` in issue `number`'s file under root; false when it is already closed or has no file.
// root is agent-written: throws unless every path component is a real directory and the file a regular file.
async function closeIssueFile(root: string, number: number): Promise<boolean> {
  const prefix = join(root, ".sandcastle/specs");
  const files = existsSync(prefix)
    ? await readdir(prefix, { recursive: true })
    : [];
  for (const file of files.filter(
    (file) =>
      Number(/^\d+-[^/]+\/issues\/(\d+)[^/]*\.md$/.exec(file)?.[1]) === number,
  )) {
    const parts = [".sandcastle", "specs", ...file.split("/")];
    for (let i = 1; i <= parts.length; i++) {
      const stat = await lstat(join(root, ...parts.slice(0, i)));
      if (i === parts.length ? !stat.isFile() : !stat.isDirectory())
        throw new CloseRefused(
          `.sandcastle/specs/${file}: not a regular file inside the repository`,
        );
    }
    const text = await readFile(join(prefix, file), "utf8");
    const issue = localIssue(file, text);
    if (issue.number !== number) continue;
    if (issue.closed) return false;
    await writeFile(
      join(prefix, file),
      editFrontmatter(text, [["status", "closed"]]),
    );
    return true;
  }
  return false;
}
