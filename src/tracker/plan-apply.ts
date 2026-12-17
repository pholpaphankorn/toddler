// Owns what an approved planning change is and how a change set is checked and rewritten; leaves reading and writing each tracker to its adapter.
export interface PlanChange {
  issue: number;
  // The queue position to record; omitted when the plan leaves it as it is.
  priority?: number;
  // The full blocker list to record; omitted when the plan leaves it as it is.
  dependencies?: number[];
}

const count = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v > 0;

// Rejects the whole set before anything is written: unknown or repeated issues, bad numbers, self or circular dependencies.
export function checkChanges(
  changes: PlanChange[],
  exists: (issue: number) => boolean,
): void {
  const seen = new Set<number>();
  const graph = new Map<number, number[]>();
  for (const c of changes) {
    if (!count(c.issue) || !exists(c.issue))
      throw new Error(`plan change names an unknown issue: ${c.issue}`);
    if (seen.has(c.issue))
      throw new Error(`plan change repeats issue #${c.issue}`);
    seen.add(c.issue);
    if (c.priority !== undefined && !count(c.priority))
      throw new Error(`#${c.issue}: priority must be a positive integer`);
    if (c.dependencies === undefined) continue;
    for (const d of c.dependencies)
      if (!count(d) || d === c.issue || !exists(d))
        throw new Error(`#${c.issue}: invalid dependency ${d}`);
    graph.set(c.issue, [...new Set(c.dependencies)]);
  }
  const state = new Map<number, 1 | 2>();
  const visit = (n: number) => {
    if (state.get(n) === 2) return;
    if (state.get(n) === 1)
      throw new Error(`plan change makes #${n} depend on itself`);
    state.set(n, 1);
    for (const d of graph.get(n) ?? []) visit(d);
    state.set(n, 2);
  };
  for (const n of graph.keys()) visit(n);
}

export const priorityLabel = (n: number) => `priority:${n}`;
export const isPriorityLabel = (name: string) => /^priority:\d+$/.test(name);

// Rewrites only the "Blocked by:" line of a body: in place when there is one, appended when there is not, removed for no blockers.
export function withBlockedBy(body: string, deps: number[]): string {
  const line = deps.length
    ? `Blocked by: ${[...new Set(deps)].map((d) => `#${d}`).join(", ")}`
    : undefined;
  const lines = body.split("\n");
  const at = lines.findIndex((l) => /^Blocked by:/i.test(l.trim()));
  if (at >= 0) {
    // GitLab reads blockers from every such line, so the others go too.
    const kept = lines.filter(
      (l, i) => i === at || !/^Blocked by:/i.test(l.trim()),
    );
    if (line) kept.splice(kept.indexOf(lines[at]), 1, line);
    else kept.splice(kept.indexOf(lines[at]), 1);
    return kept.join("\n");
  }
  if (!line) return body;
  return `${body.replace(/\s*$/, "")}${body.trim() ? "\n\n" : ""}${line}\n`;
}

// Sets or adds one "key: value" line inside a file's frontmatter, leaving every other line as written; makes the frontmatter when there is none.
export function withFrontmatter(
  text: string,
  key: string,
  value: string,
): string {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(\r?\n|$)/.exec(text);
  if (!match) return `---\n${key}: ${value}\n---\n${text}`;
  const lines = match[1].split(/\r?\n/);
  const at = lines.findIndex((l) => new RegExp(`^${key}:`).test(l.trim()));
  if (at >= 0) lines[at] = `${key}: ${value}`;
  else lines.push(`${key}: ${value}`);
  return `---\n${lines.join("\n")}\n---${match[2]}${text.slice(match[0].length)}`;
}
