// Owns the marked toddler block in agent files; leaves the templates and writing files to other kit files.
export const start = "<!-- toddler:start -->";
export const end = "<!-- toddler:end -->";
// Shaped as Prettier formats Markdown (a blank line after the start marker), so setup and a
// formatter never undo each other's change to this block.
const block = `${start}

## Specs and issues for toddler

toddler builds this repo's issues. When you write a spec or break one into issues and the to-spec / to-tickets skill (github.com/mattpocock/skills) isn't already loaded, run \`toddler skill to-spec\` or \`toddler skill to-tickets\` and follow what it prints. Any spec, issue, ticket, plan, or planning map you write (by hand, or with any skill: to-spec, to-tickets, wayfinder, triage, or another) goes where \`.sandcastle/templates/spec.md\` and \`.sandcastle/templates/issue.md\` say, in their shape and with the labels toddler needs. These override every skill's own tracker steps and default locations, such as \`.scratch/\`. A planning map is a spec; its decision tickets are issues of that spec. A ticket a person, not toddler, should handle (research, a question, a decision) carries the label the issue template gives for that. If an issue isn't written that way, toddler never picks it up.

(Written by \`toddler setup\`; anything between these markers is replaced on the next run.)
${end}`;

const count = (text: string, marker: string) => text.split(marker).length - 1;

/** Puts the toddler block into an agent file's text: appended, or replacing only what is between the markers. */
export function spliceBlock(file: string, text: string): string {
  const starts = count(text, start);
  const ends = count(text, end);
  if (!starts && !ends)
    return text ? `${text.replace(/\n*$/, "\n")}\n${block}\n` : `${block}\n`;
  const from = text.indexOf(start);
  const to = text.indexOf(end);
  if (starts !== 1 || ends !== 1 || to < from)
    throw new Error(
      `${file}: needs exactly one ${start} followed by one ${end}; fix the markers and rerun toddler setup`,
    );
  return text.slice(0, from) + block + text.slice(to + end.length);
}
