// Shapes the two issues an undecided askBefore finding becomes: an adult decision and the toddler follow-up that builds its answer.
export interface Decision {
  question: string;
  options: string[];
  recommendation: string;
}

export const DECISION_MARKER = "<!-- toddler-decision -->";
export const followUpMarker = (decision: number) =>
  `<!-- toddler-follow-up: #${decision} -->`;
export const readFollowUp = (body: string | null | undefined) => {
  const found = /^<!-- toddler-follow-up: #(\d+) -->$/m.exec(body ?? "");
  return found ? Number(found[1]) : undefined;
};

// The person records their choice under "## Decision"; the placeholder stands there until then.
export const DECISION_PLACEHOLDER =
  "_A person records the chosen option here._";

export const decisionText = (decision: Decision) =>
  [
    `## Question\n\n${decision.question}`,
    `## Options\n\n${decision.options.map((o, i) => `${i + 1}. ${o}`).join("\n")}`,
    `## Recommendation\n\n${decision.recommendation}`,
    `## Decision\n\n${DECISION_PLACEHOLDER}`,
  ].join("\n\n");

export const followUpText = (ref: string) =>
  `## What to build\n\nBuild the option recorded under "Decision" in ${ref}. This issue is blocked until that decision is closed.`;

// The lines under "## Decision" of a decision issue's text, without the placeholder.
export function decisionLines(text: string): string[] {
  const start = text.search(/^## Decision[ \t]*$/m);
  if (start < 0) return [];
  const rest = text
    .slice(start)
    .split(/\r\n|\r|\n/)
    .slice(1);
  const end = rest.findIndex((line) => /^#{1,2} /.test(line));
  return (end < 0 ? rest : rest.slice(0, end))
    .map((line) => line.trim())
    .filter((line) => line && line !== DECISION_PLACEHOLDER);
}
