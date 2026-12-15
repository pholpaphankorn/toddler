// Cuts and cleans CI / verify output so it is safe to hand to an agent or store in state.json.
const MAX_LINES = 200;
const MAX_BYTES = 16 * 1024;
const TOTAL_BYTES = 48 * 1024;

const SECRETS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /Authorization:[ \t]*Bearer[ \t]+\S+/gi,
  /\bgh[pos]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_\w{20,}/g,
  /\bglpat-[\w-]{20,}/g,
  /\bsk-ant-[\w-]{20,}/g,
  /\bsk-[\w-]{20,}/g,
  /\bAKIA[0-9A-Z]{16}/g,
  /\bxox[bp]-[\w-]{10,}/g,
];
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g;
const GH_PREFIX = /^[^\t\n]*\t[^\t\n]*\t\d{4}-\d\d-\d\dT[\d:.]+Z ?/;
const GITLAB_SECTION = /section_(?:start|end):\d+:[\w.-]+(?:\[[^\]]*\])?/g;
// \r is handled per line before this runs; only \t and \n survive.
const CONTROL = /[\x00-\x08\x0b-\x1f\x7f]/g;

function clean(text: string): string[] {
  const out = text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) =>
      line
        .replace(GH_PREFIX, "")
        .replace(GITLAB_SECTION, "")
        .split("\r")
        .pop()!,
    )
    .join("\n")
    .replace(ANSI, "")
    .replace(CONTROL, "");
  return SECRETS.reduce((s, re) => s.replace(re, "[redacted]"), out).split(
    "\n",
  );
}

// Masks known token shapes in one piece of text.
export const redact = (text: string) =>
  SECRETS.reduce((s, re) => s.replace(re, "[redacted]"), text);

const bytes = (text: string) => Buffer.byteLength(text);

// Last `limit` bytes of one line, without splitting a multibyte character.
function tailBytes(line: string, limit: number): string {
  const buffer = Buffer.from(line);
  let start = buffer.length - limit;
  while (start < buffer.length && (buffer[start]! & 0xc0) === 0x80) start++;
  return buffer.subarray(start).toString();
}

function headBytes(line: string, limit: number): string {
  const buffer = Buffer.from(line);
  let end = Math.min(buffer.length, Math.max(0, limit));
  while (end < buffer.length && (buffer[end]! & 0xc0) === 0x80) end--;
  return buffer.subarray(0, end).toString();
}

export function logTail(text: string): string {
  const all = clean(text);
  while (all.length && all[all.length - 1] === "") all.pop();
  let kept = all.slice(-MAX_LINES);
  let size = 0;
  let from = kept.length;
  while (from > 0 && size + bytes(kept[from - 1]!) + 1 <= MAX_BYTES)
    size += bytes(kept[--from]!) + 1;
  kept = kept.slice(from);
  // One line alone over the cap: keep its end.
  if (!kept.length && all.length) kept = [tailBytes(all.at(-1)!, MAX_BYTES)];
  const cut = all.length - kept.length;
  return (cut ? [`[… ${cut} earlier lines cut]`, ...kept] : kept).join("\n");
}

interface Block {
  start: number;
  end: number;
}

// Node 23 and later print the spec reporter by default, even to a pipe. It lists every failure after
// its summary, under a header at column 0: an optional `test at` line, the title line, then the error,
// each of its lines indented at least two spaces, and a blank line before the next failure.
// Returns those blocks and every line of their sections, header and blank separators included.
function specFailures(all: string[]): { blocks: Block[]; lines: Set<number> } {
  const blocks: Block[] = [];
  const lines = new Set<number>();
  const header = (line: string) => line.trimEnd() === "✖ failing tests:";
  for (let i = 0; i < all.length; i++) {
    if (!header(all[i]!)) continue;
    const section: Block[] = [];
    for (let j = i + 1; j < all.length; j++) {
      const line = all[j]!;
      if (!line.trim()) continue;
      if (/^\s/.test(line)) {
        // The reporter indents an error's blank lines too; if output lost that indent, the error goes on past them.
        if (!section.length) break;
        section.at(-1)!.end = j + 1;
        continue;
      }
      if (header(line)) break;
      const start = j;
      if (line.startsWith("test at ")) {
        if (!all[j + 1]?.trim() || /^\s/.test(all[j + 1]!)) break;
        j++;
      } else if (!line.startsWith("✖ ")) break;
      section.push({ start, end: j + 1 });
    }
    if (!section.length) continue;
    blocks.push(...section);
    // The reporter prints a blank line before its header too.
    const first = i > 0 && !all[i - 1]!.trim() ? i - 1 : i;
    for (let k = first; k < section.at(-1)!.end; k++) lines.add(k);
    i = section.at(-1)!.end - 1;
  }
  return { blocks, lines };
}

// Verify notes keep failure blocks (TAP `not ok` diagnostics and the spec reporter's
// failing tests) before the remaining output tail.
export function verifyTail(text: string): string {
  const all = clean(text);
  while (all.length && all.at(-1) === "") all.pop();
  const spec = specFailures(all);
  const blocks: Block[] = [...spec.blocks];
  for (let i = 0; i < all.length; i++) {
    // A `not ok` line inside a spec error is part of that error, not a TAP failure.
    if (spec.lines.has(i) || !/^\s*not ok\b/.test(all[i]!)) continue;
    const start = i;
    const opener = /^(\s*)---\s*$/.exec(all[i + 1] ?? "");
    if (opener) {
      i++;
      while (i + 1 < all.length && all[i]!.trimEnd() !== `${opener[1]}...`) {
        const next = all[i + 1]!;
        if (next.trim() && /^\s*/.exec(next)![0].length < opener[1]!.length)
          break;
        i++;
      }
    }
    blocks.push({ start, end: i + 1 });
  }
  if (!blocks.length) return logTail(text);
  blocks.sort((a, b) => a.start - b.start);

  const selected: string[] = [];
  const failureLines = new Set(spec.lines);
  for (const block of blocks)
    for (let i = block.start; i < block.end; i++) failureLines.add(i);
  const remaining = all.filter((_, i) => !failureLines.has(i));
  // TAP ends with `# fail N`; the spec reporter prints `ℹ fail N` before its failing tests.
  const summary = remaining.findLastIndex((line) =>
    /^\s*(?:#|ℹ) fail\s+\d+\s*$/.test(line),
  );
  if (summary >= 0) remaining[summary] = headBytes(remaining[summary]!, 1024);
  const required = summary >= 0 ? remaining[summary]! : remaining.at(-1);
  const cutNotice =
    remaining.length > 1
      ? `[… ${remaining.length - 1} earlier lines cut]`
      : undefined;
  const fits = (lines: string[]) =>
    lines.length <= MAX_LINES && bytes(lines.join("\n")) <= MAX_BYTES;
  let count = 0;
  for (const block of blocks) {
    const lines = all.slice(block.start, block.end);
    const more = blocks.length - count - 1;
    const reserve = [
      ...(more ? [`[… ${more} more failure blocks cut]`] : []),
      ...(cutNotice ? [cutNotice] : []),
      ...(required
        ? [
            summary >= 0
              ? required
              : tailBytes(required, Math.min(bytes(required), 1)),
          ]
        : []),
    ];
    if (!fits([...selected, ...lines, ...reserve])) break;
    selected.push(...lines);
    count++;
  }
  if (!count) {
    const notice = "[… failure block truncated]";
    const reserve = [
      notice,
      ...(blocks.length > 1
        ? [`[… ${blocks.length - 1} more failure blocks cut]`]
        : []),
      ...(cutNotice ? [cutNotice] : []),
      ...(required ? [summary >= 0 ? required : tailBytes(required, 1)] : []),
    ];
    for (const line of all.slice(blocks[0]!.start, blocks[0]!.end)) {
      if (!fits([...selected, line, ...reserve])) {
        if (!selected.length) {
          const available = MAX_BYTES - bytes([...reserve, ""].join("\n"));
          selected.push(headBytes(line, available));
        }
        break;
      }
      selected.push(line);
    }
  }
  const more = blocks.length - count - (count ? 0 : 1);
  const prefix = [
    ...selected,
    ...(!count ? ["[… failure block truncated]"] : []),
    ...(more ? [`[… ${more} more failure blocks cut]`] : []),
  ];
  const tail: string[] = [];
  let start = remaining.length;
  if (summary >= 0) {
    while (start > summary + 1) {
      const cut = start - 2;
      if (
        !fits([
          ...prefix,
          remaining[summary]!,
          ...(cut ? [`[… ${cut} earlier lines cut]`] : []),
          remaining[start - 1]!,
          ...tail,
        ])
      )
        break;
      tail.unshift(remaining[--start]!);
    }
    if (start > summary + 1) {
      if (!tail.length) {
        const notice = `[… ${start - 1} earlier lines cut]`;
        const available =
          MAX_BYTES -
          bytes([...prefix, remaining[summary]!, notice, ""].join("\n"));
        if (available > 0 && prefix.length + 3 <= MAX_LINES)
          tail.push(tailBytes(remaining[start - 1]!, available));
      }
      return headBytes(
        [
          ...prefix,
          remaining[summary]!,
          `[… ${start - 1} earlier lines cut]`,
          ...tail,
        ].join("\n"),
        MAX_BYTES,
      );
    }
    tail.unshift(remaining[summary]!);
    start = summary;
  } else if (required) {
    const notice =
      remaining.length > 1
        ? [`[… ${remaining.length - 1} earlier lines cut]`]
        : [];
    const available = MAX_BYTES - bytes([...prefix, ...notice, ""].join("\n"));
    tail.push(
      bytes(required) <= available
        ? required
        : tailBytes(required, Math.max(0, available)),
    );
    start--;
  }
  while (start > 0) {
    const line = remaining[start - 1]!;
    const notice = start > 1 ? [`[… ${start - 1} earlier lines cut]`] : [];
    if (!fits([...prefix, ...notice, line, ...tail])) break;
    tail.unshift(line);
    start--;
  }
  const cut = start;
  return headBytes(
    [...prefix, ...(cut ? [`[… ${cut} earlier lines cut]`] : []), ...tail].join(
      "\n",
    ),
    MAX_BYTES,
  );
}

export interface FailingCheck {
  name: string;
  link?: string;
  log?: string;
}
export interface CheckTail {
  name: string;
  link?: string;
  tail?: string;
}
// Checks in the given order each get a tail until the 48 KB budget runs out; the rest are names only.
export function logTails(checks: FailingCheck[]): {
  checks: CheckTail[];
  note?: string;
} {
  let used = 0;
  let exhausted = false;
  let more = 0;
  const out = checks.map(({ name, link, log }): CheckTail => {
    if (log === undefined) return { name, link };
    const tail = exhausted ? undefined : logTail(log);
    if (tail !== undefined && used + bytes(tail) <= TOTAL_BYTES) {
      used += bytes(tail);
      return { name, link, tail };
    }
    exhausted = true;
    more++;
    return { name, link };
  });
  return {
    checks: out,
    note: more ? `[${more} more failing checks: names only]` : undefined,
  };
}

// A fence one backtick longer than the longest run inside the tail (min 3).
export function fence(tail: string): string {
  const longest = Math.max(
    0,
    ...(tail.match(/`+/g) ?? []).map((run) => run.length),
  );
  const ticks = "`".repeat(Math.max(3, longest + 1));
  return `${ticks}\n${tail}\n${ticks}`;
}
