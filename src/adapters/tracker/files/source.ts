// Owns listing the spec and issue files of one base ref or of the working tree, with a reader for each; leaves parsing them to issue-file.ts.
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { Command } from "../../../infrastructure/utils/index.ts";

export const SPECS = ".sandcastle/specs/";
// An issue file: <spec>/issues/<file>.md, relative to SPECS.
export const ISSUE_FILE = /^[^/]+\/issues\/[^/]+\.md$/;
export type SpecFile = [path: string, read: () => Promise<string>];
// Where spec files are read from: the working tree of `root`, or the commit `ref` names.
export interface SpecsAt {
  root: string;
  git: Command;
  ref?: string;
}

// Spec and issue files as [path under .sandcastle/specs/, its reader]: from the ref when given, else the working tree.
export async function specFiles({
  root,
  git,
  ref,
}: SpecsAt): Promise<SpecFile[]> {
  if (ref) {
    const tree = await git("git", ["ls-tree", "-r", "-z", ref, "--", SPECS], {
      cwd: root,
    });
    return tree.split("\0").flatMap((entry) => {
      const path = /^100(?:644|755) blob \w+\t(.*)$/s.exec(entry)?.[1];
      return path?.startsWith(SPECS)
        ? [
            [
              path.slice(SPECS.length),
              () => git("git", ["show", `${ref}:${path}`], { cwd: root }),
            ] as SpecFile,
          ]
        : [];
    });
  }
  const files = existsSync(join(root, SPECS))
    ? await readdir(join(root, SPECS), { recursive: true })
    : [];
  return files.map((file) => [
    file,
    () => readFile(join(root, SPECS, file), "utf8"),
  ]);
}
