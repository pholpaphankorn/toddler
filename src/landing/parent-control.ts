// Owns the check whether a change touches the committed Parent Controls config, and the hold reason it gives; leaves merging and holding to the Landing.
import { isDeepStrictEqual } from "node:util";

export const holdReason = "Parent Controls rules are waiting for phol to merge";

export async function changesParentControl(
  git: (args: string[]) => Promise<string>,
  base: string,
  head: string,
): Promise<boolean> {
  const path = ".sandcastle/config.json";
  if (!(await git(["diff", "--name-only", `${base}...${head}`, "--", path])))
    return false;
  const rules = async (revision: string) => {
    if (!(await git(["ls-tree", "--name-only", revision, "--", path])))
      return undefined;
    const text = await git(["show", `${revision}:${path}`]);
    return text.trim() ? JSON.parse(text).parentControl : undefined;
  };
  return !isDeepStrictEqual(
    await rules(await git(["merge-base", base, head])),
    await rules(head),
  );
}
