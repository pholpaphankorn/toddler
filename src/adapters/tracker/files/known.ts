// Owns the known issues the finding dedupe reads: each open issue file, and the issue of each finding branch not yet landed or pending. Leaves reading issue files to issue-file.ts.
import type { KnownIssue } from "../../../domain/findings/index.ts";
import { readFollowUp, readKey } from "../../../domain/findings/index.ts";
import { gitIn } from "./commit.ts";
import { findingBranches, findingLanded, isPending } from "./finding.ts";
import { localIssue } from "./issue-file.ts";
import {
  ISSUE_FILE,
  SPECS,
  specFiles,
  type SpecFile,
  type SpecsAt,
} from "./source.ts";

// Known issues from the files at `at` and from the held finding branches; a finding branch is left out while it is
// pending, and once its finding has landed on the ref, which then gives its issue as it is there.
export async function knownIssues(at: SpecsAt): Promise<KnownIssue[]> {
  const { root, git } = at;
  const run = gitIn(git, root);
  const head = at.ref ?? "HEAD";
  const files: SpecFile[] = (await specFiles(at)).filter(([file]) =>
    ISSUE_FILE.test(file),
  );
  for (const { number, sha } of await findingBranches(at)) {
    if (await isPending(at, number)) continue;
    if (await findingLanded(at, { number, sha }, head)) continue;
    const tree = await run(
      "ls-tree",
      "-r",
      "--name-only",
      sha,
      "--",
      SPECS.slice(0, -1),
    );
    // The branch is named by its highest number: a decision's follow-up sits one above the decision.
    const names = tree.split("\n");
    const find = (n: number): SpecFile | undefined => {
      const path = names.find((name) =>
        new RegExp(`/issues/${n}-[^/]+\\.md$`).test(name),
      );
      return path
        ? [path.slice(SPECS.length), () => run("show", `${sha}:${path}`)]
        : undefined;
    };
    const entry = find(number);
    if (!entry) continue;
    files.push(entry);
    const decision = readFollowUp(await entry[1]());
    const decided = decision === undefined ? undefined : find(decision);
    if (decided) files.push(decided);
  }
  return Promise.all(
    files.map(async ([file, text]) => {
      const issue = localIssue(file, await text());
      const known: KnownIssue = {
        number: issue.number,
        title: issue.title,
        state: issue.closed ? "closed" : "open",
        labels: issue.labels,
        key: readKey(issue.body),
      };
      if (issue.closed) {
        known.wontfix = issue.labels.includes("wontfix");
        // The file's last commit is when it was closed.
        const when = await run(
          "log",
          "-1",
          "--format=%ct",
          head,
          "--",
          `${SPECS}${file}`,
        ).catch(() => "");
        if (Number(when)) known.closedAt = Number(when) * 1000;
      }
      return known;
    }),
  );
}
