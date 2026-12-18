// Owns the known issues the finding dedupe reads: each open issue file, and the issue of each finding branch not yet landed or pending. Leaves reading issue files to issue-file.ts.
import type { KnownIssue } from "../../findings/index.ts";
import { readFollowUp, readKey } from "../../findings/index.ts";
import { gitIn } from "./commit.ts";
import { localIssue } from "./issue-file.ts";
import {
  ISSUE_FILE,
  SPECS,
  specFiles,
  type SpecFile,
  type SpecsAt,
} from "./source.ts";

// Known issues from the files at `at` and from the held finding branches; a finding branch is left out while it is
// pending, and once it is an ancestor of the ref.
export async function knownIssues(at: SpecsAt): Promise<KnownIssue[]> {
  const { root, git } = at;
  const run = gitIn(git, root);
  const head = at.ref ?? "HEAD";
  const files: SpecFile[] = (await specFiles(at)).filter(([file]) =>
    ISSUE_FILE.test(file),
  );
  const branches = (
    await run("for-each-ref", "--format=%(refname)", "refs/heads/toddler")
  )
    .split("\n")
    .filter((ref) => /^refs\/heads\/toddler\/finding-\d+$/.test(ref));
  for (const branch of branches) {
    const number = /finding-(\d+)$/.exec(branch)?.[1];
    if (!number) continue;
    const pending = await run(
      "show-ref",
      "--verify",
      "--quiet",
      `refs/toddler/pending/finding-${number}`,
    ).then(
      () => true,
      () => false,
    );
    if (pending) continue;
    const landed = await run("merge-base", "--is-ancestor", branch, head).then(
      () => true,
      () => false,
    );
    if (landed) continue;
    const tree = await run(
      "ls-tree",
      "-r",
      "--name-only",
      branch,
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
        ? [path.slice(SPECS.length), () => run("show", `${branch}:${path}`)]
        : undefined;
    };
    const entry = find(Number(number));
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
