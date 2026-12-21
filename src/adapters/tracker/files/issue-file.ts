// Owns parsing one issue file: its number, title, labels, blockers, status and body. Leaves finding the files to source.ts.
import type { Issue } from "../../../domain/issues/index.ts";
// .sandcastle/specs/<spec-number>-<slug>/issues/<number>-<slug>.md (next to that spec's spec.md), with optional "key: value" frontmatter
// (title, labels: [a, b], blocked_by: [1, 2], status: closed). Issue numbers are unique across specs.
export type IssueFile = Issue & {
  blockedBy: number[];
  closed: boolean;
  file: string;
  assignee?: string;
};
export function localIssue(file: string, text: string): IssueFile {
  const number = Number(/^\d+-[^/]+\/issues\/(\d+)[^/]*\.md$/.exec(file)?.[1]);
  if (!number)
    throw new Error(
      `.sandcastle/specs/${file}: path must be <spec-number>-<slug>/issues/<issue-number>-<slug>.md, e.g. 1-auth/issues/3-fix-login.md`,
    );
  const name = file.slice(file.lastIndexOf("/") + 1);
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  const fields: Record<string, string> = {};
  for (const line of match?.[1].split(/\r?\n/) ?? []) {
    const pair = /^(\w+):\s*(.*)$/.exec(line.trim());
    if (pair) fields[pair[1]] = pair[2];
  }
  // A quoted value is JSON, so a title with `: `, `#` or a leading `[` reads back as written.
  if (fields.title?.startsWith('"'))
    try {
      fields.title = JSON.parse(fields.title);
    } catch {
      // Not valid JSON: keep it as written.
    }
  const list = (value = "") =>
    value
      .replace(/^\[|\]$/g, "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
  const blockedBy = list(fields.blocked_by).map(Number);
  if (blockedBy.some((value) => !Number.isInteger(value)))
    throw new Error(
      `.sandcastle/specs/${file}: blocked_by must list issue numbers`,
    );
  return {
    number,
    title:
      fields.title ||
      name.replace(/^\d+-?|\.md$/g, "").replace(/-/g, " ") ||
      `Issue ${number}`,
    body: match ? text.slice(match[0].length) : text,
    labels: list(fields.labels),
    blockedBy,
    closed: fields.status?.toLowerCase() === "closed",
    assignee: fields.assignee || undefined,
    priority: /^\d+$/.test(fields.priority ?? "")
      ? Number(fields.priority)
      : undefined,
    file,
  };
}
