// Owns the one editor for an issue file's frontmatter: sets `key: value` lines and optionally replaces the body; leaves every other line as written. Leaves reading the fields to issue-file.ts.
// A key that repeats is replaced on every line, so the last value a reader sees is the one written.
export function editFrontmatter(
  text: string,
  set: [key: string, value: string][],
  body?: string,
): string {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(\r?\n|$)/.exec(text);
  const rest = body ?? (match ? text.slice(match[0].length) : text);
  const lines = match ? match[1].split(/\r?\n/) : [];
  for (const [key, value] of set) {
    const line = `${key}: ${value}`;
    const matches = (l: string) => new RegExp(`^${key}:`).test(l.trim());
    if (lines.some(matches)) {
      for (let i = 0; i < lines.length; i++)
        if (matches(lines[i])) lines[i] = line;
    } else lines.push(line);
  }
  if (!lines.length) return rest;
  return `---\n${lines.join("\n")}\n---\n${rest}`;
}
