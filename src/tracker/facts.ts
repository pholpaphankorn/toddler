// Owns the facts each issue source (the config's `issues` setting) states: whether its issues live on the forge. Leaves the files tracker and the forge tracker to their own files.
export type IssueSource = "forge" | "files";

export const trackerFacts: Record<IssueSource, { onForge: boolean }> = {
  forge: { onForge: true },
  files: { onForge: false },
};
