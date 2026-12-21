// Owns reading the Markdown prompts in prompts/ and a project's own role instructions file, filling their placeholders and joining them, and the Prompt type that only these functions make. Leaves choosing which prompt a stage gets to its caller.
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

declare const made: unique symbol;
// Text handed to an agent. Only this file makes one, so inline text cannot reach an agent call.
export type Prompt = string & { readonly [made]: true };

const folder = fileURLToPath(new URL("../../../prompts/", import.meta.url));

// A file is its text above the first "## " heading (key ""), then one text per heading. A text ends at the next heading; the newline that ends the file, or the one blank line before the next heading, is not part of it, so one more blank line keeps a final newline. A heading repeated in one file throws, since the later text would hide the earlier one.
export function parseSections(text: string, file: string): Map<string, string> {
  const sections = new Map<string, string>();
  let name = "";
  let lines: string[] = [];
  const end = () => {
    if (sections.has(name))
      throw new Error(`Prompt file prompts/${file}.md repeats ## ${name}`);
    if (lines.at(-1) === "") lines.pop();
    sections.set(name, lines.join("\n"));
  };
  for (const line of text.split("\n")) {
    const heading = /^## (\S+)$/.exec(line);
    if (!heading) {
      lines.push(line);
      continue;
    }
    end();
    name = heading[1]!;
    lines = [];
  }
  end();
  return sections;
}

// Read on every call, not cached: an edit to a shipped prompt reaches the next stage.
function sectionsOf(file: string): Map<string, string> {
  let text: string;
  try {
    text = readFileSync(`${folder}${file}.md`, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      throw new Error(`No prompt file prompts/${file}.md`, { cause: error });
    throw error;
  }
  return parseSections(text, file);
}

// "role/file" is the text above a file's first heading; "role/file#section" is one section. {{key}} takes its value; a placeholder without a value, or a value without a placeholder, throws.
export function prompt(
  name: string,
  values: Record<string, string | number> = {},
): Prompt {
  const [file, section = ""] = name.split("#") as [string, string?];
  const text = sectionsOf(file).get(section);
  if (text === undefined) throw new Error(`No prompt ${name}`);
  const used = new Set<string>();
  const filled = text.replace(/\{\{(\w+)\}\}/g, (_, key: string) => {
    if (!Object.hasOwn(values, key))
      throw new Error(`Prompt ${name} has no value for {{${key}}}`);
    used.add(key);
    return String(values[key]);
  });
  const unused = Object.keys(values).filter((key) => !used.has(key));
  if (unused.length)
    throw new Error(`Prompt ${name} has no {{${unused[0]}}} for its value`);
  return filled as Prompt;
}

// Parts in order, skipping empty ones. `end` follows the last part.
export function joinPrompts(
  parts: readonly (Prompt | undefined)[],
  separator = "\n\n",
  end = "",
): Prompt {
  const kept = parts.filter((part) => part);
  return (kept.length ? kept.join(separator) + end : "") as Prompt;
}

// The project's own instructions for a role: the file roles.<role>.prompt names, relative to the project root, or undefined when it names none. The file takes the place of the role's bundled instructions.md, so, as with that file, its final newline is not part of the text; nothing in it is filled. Read on every call, like the bundled prompts.
export async function projectInstructions(
  root: string,
  file: string | undefined,
): Promise<Prompt | undefined> {
  if (!file) return undefined;
  return (await readFile(join(root, file), "utf8")).replace(
    /\r?\n$/,
    "",
  ) as Prompt;
}

// A note the host saved in run state after a failed stage and now hands the agent again.
export function savedPrompt(text: string): Prompt {
  return text as Prompt;
}
