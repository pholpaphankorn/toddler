// Owns parsing and validating the review verdict; leaves running the review and acting on it to the runner.
export interface ReviewReport {
  verdict: "approved" | "changes_requested";
  findings: string[];
  summary: string;
  validation: string;
}

export function reviewReport(text: string): ReviewReport {
  const matches = [
    // body must start with "{" (after whitespace) so a prose mention of the tag is not taken as the verdict
    ...text.matchAll(
      /<sandcastle-review>\s*(\{[\s\S]*?)<\/sandcastle-review>/g,
    ),
  ];
  if (matches.length !== 1)
    throw new Error("Review must contain exactly one structured verdict");
  const value = JSON.parse(matches[0][1]);
  if (
    !["approved", "changes_requested"].includes(value.verdict) ||
    !Array.isArray(value.findings) ||
    !value.findings.every((entry: unknown) => typeof entry === "string") ||
    typeof value.summary !== "string" ||
    typeof value.validation !== "string" ||
    (value.verdict === "approved" && value.findings.length) ||
    (value.verdict === "changes_requested" && !value.findings.length)
  )
    throw new Error("Invalid review verdict");
  return value;
}
