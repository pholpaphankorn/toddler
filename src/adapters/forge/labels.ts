// Owns the label setup, the spec-children check, doctor's issue checks and the priority field both forges share; leaves each forge's API calls to its own file.
import { type Issue, priorityOf, ready } from "../../domain/issues/index.ts";
import { type Config } from "../../domain/config/index.ts";
export const toddlerLabels = (config: Config) => [
  ...new Set([
    config.issueLabel,
    config.parallelLabel,
    config.adultLabel,
    ...config.blockedLabels,
  ]),
];

export async function setupLabels(
  config: Config,
  run: (args: string[]) => Promise<unknown>,
  path: string,
  color: string,
  existing: () => Promise<string[]>,
  caseInsensitive = false,
): Promise<{ name: string; operation: "lookup" | "create" | "conflict" }[]> {
  const failed: {
    name: string;
    operation: "lookup" | "create" | "conflict";
  }[] = [];
  let names: string[];
  try {
    names = await existing();
  } catch {
    return toddlerLabels(config).map((name) => ({ name, operation: "lookup" }));
  }
  for (const name of toddlerLabels(config)) {
    if (names.includes(name)) continue;
    if (
      caseInsensitive &&
      names.some((existing) => existing.toLowerCase() === name.toLowerCase())
    ) {
      failed.push({ name, operation: "conflict" });
      continue;
    }
    try {
      await run([
        "api",
        path,
        "-X",
        "POST",
        "-f",
        `name=${name}`,
        "-f",
        `color=${color}`,
      ]);
      names.push(name);
    } catch {
      failed.push({ name, operation: "create" });
    }
  }
  return failed;
}
// An issue's priority, present only when a `priority:<n>` label says so.
export function priorityField(labels: string[]) {
  const priority = priorityOf(labels);
  return priority === undefined ? {} : { priority };
}

// Doctor's checks for issues on the forge: the issue label, the spec children and each toddler label. None when issues live in files.
export function forgeIssueChecks(
  config: Config,
  checkLabel: (name: string) => Promise<string>,
  specChildrenCheck: () => Promise<string>,
): [string, () => Promise<string>][] {
  if (config.issues !== "forge") return [];
  return [
    ["Issue label", () => checkLabel(config.issueLabel)],
    ["Spec children", specChildrenCheck],
    ...toddlerLabels(config)
      .filter((name) => name !== config.issueLabel)
      .map((name): [string, () => Promise<string>] => [
        `Label ${name}`,
        () => checkLabel(name),
      ]),
  ];
}

// Open spec children toddler would never pick: no issueLabel, and not adult/blocked on purpose.
export function specChildren(
  config: Config,
  children: { number: number; labels: string[] }[],
): string {
  const checked = children.filter((child) =>
    ready({ labels: child.labels } as Issue, config),
  );
  const missing = checked
    .filter((child) => !child.labels.includes(config.issueLabel))
    .map((child) => child.number)
    .sort((a, b) => a - b);
  if (!missing.length)
    return `${checked.length} open, all labelled ${config.issueLabel}`;
  throw new Error(
    `${missing.length} missing ${config.issueLabel}: ${missing
      .slice(0, 10)
      .map((number) => `#${number}`)
      .join(
        ", ",
      )}${missing.length > 10 ? ` (+${missing.length - 10} more)` : ""}`,
  );
}
