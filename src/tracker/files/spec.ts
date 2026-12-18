// Owns reading one spec: its folder's spec.md and the issue files beside it, as the Spec the tracker returns. Leaves listing files to source.ts.
import type { Spec } from "../index.ts";
import { localIssue } from "./issue-file.ts";
import { specFiles, type SpecsAt } from "./source.ts";

export async function readSpec(at: SpecsAt, id: number): Promise<Spec> {
  const all = await specFiles(at);
  const folders = [
    ...new Set(
      all
        .map(([file]) => file.split("/")[0])
        .filter((name) => name.startsWith(`${id}-`)),
    ),
  ];
  if (folders.length !== 1)
    throw new Error(`Expected one folder for spec ${id}`);
  const folder = folders[0];
  const spec = all.find(([file]) => file === `${folder}/spec.md`);
  if (!spec) throw new Error(`Spec ${id} has no spec.md`);
  const body = await spec[1]();
  const issues = await Promise.all(
    all
      .filter(
        ([file]) =>
          file.startsWith(`${folder}/issues/`) &&
          file.endsWith(".md") &&
          !file.slice(folder.length + 8).includes("/"),
      )
      .map(async ([file, text]) => {
        const issue = localIssue(file, await text());
        return {
          number: issue.number,
          title: issue.title,
          state: issue.closed ? ("closed" as const) : ("open" as const),
        };
      }),
  );
  return {
    id,
    title:
      /^#\s+(.+)\s*$/m.exec(body)?.[1].trim() ??
      folder.slice(String(id).length + 1).replace(/-/g, " "),
    body,
    issues,
  };
}
