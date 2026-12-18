// Owns the two lines a GitLab issue body carries for toddler, `Spec: #N` and `Blocked by: #A, #B`, and how they are read; leaves what the tracker and setup do with them to their own files.

export const bodyLines = (body: string | null | undefined): string[] =>
  (body ?? "").split(/\r?\n/);

// The lines that begin `Spec:` in any case, whether or not they name an issue.
export const specLines = (body: string | null | undefined): string[] =>
  bodyLines(body).filter((line) => /^Spec:/i.test(line));

// The issue number a well-formed `Spec: #N` line names, as written (`#007` keeps its zeros); undefined for any other line.
export const specRef = (line: string): string | undefined =>
  /^Spec:\s*#(\d+)\s*$/i.exec(line)?.[1];

// Every well-formed Spec line's number, in body order.
export const specNumbers = (body: string | null | undefined): number[] =>
  bodyLines(body).flatMap((line) => {
    const ref = specRef(line);
    return ref === undefined ? [] : [Number(ref)];
  });

// Each `Blocked by:` line with the text after its label, which names the blockers.
export const blockedByLines = (
  body: string | null | undefined,
): { line: string; refs: string }[] =>
  bodyLines(body).flatMap((line) => {
    const match = /^Blocked by:\s*(.*)$/i.exec(line);
    return match ? [{ line, refs: match[1] }] : [];
  });

// The `#N` references in a text, as written.
export const refDigits = (text: string): string[] =>
  [...text.matchAll(/#(\d+)/g)].map((ref) => ref[1]);

// Whether a blocker text names issues only: `#1`, or `#1, #2`.
export const isBlockerList = (refs: string): boolean =>
  /^#\d+(?:\s*,\s*#\d+)*\s*$/.test(refs);
