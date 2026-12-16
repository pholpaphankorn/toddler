// Owns turning a finding into a forge issue (labels, body, fingerprint marker); leaves the API calls to each forge.
import { createHash } from "node:crypto";
import type { Finding } from "./index.ts";

import { findingNotes, norm } from "../findings/index.ts";

// A stable fingerprint of what the finding says, so a later dedupe can match it.
export const fingerprint = (finding: Finding) =>
  createHash("sha256")
    .update(
      JSON.stringify([
        norm(finding.title),
        finding.steps.map(norm),
        norm(finding.expected),
        norm(finding.actual),
        ...(finding.regressionOf === undefined ? [] : [finding.regressionOf]),
      ]),
    )
    .digest("hex")
    .slice(0, 16);

export const readMarker = (body: string | null | undefined) =>
  /<!-- toddler-finding: ([0-9a-f]+) -->\s*$/.exec(body ?? "")?.[1];

export const findingBody = (finding: Finding) =>
  [
    `## Steps to reproduce\n\n${finding.steps.map((s, i) => `${i + 1}. ${s}`).join("\n")}`,
    `## Expected\n\n${finding.expected}`,
    `## Actual\n\n${finding.actual}`,
    `## Acceptance criteria\n\n${finding.acceptance.map((a) => `- [ ] ${a}`).join("\n")}`,
    ...findingNotes(finding),
    `<!-- toddler-finding: ${fingerprint(finding)} -->`,
  ].join("\n\n");

// Creates the issue once: an issue the role already filed with this fingerprint is returned instead of a second one.
// A failed read or write throws and creates nothing, so a retry starts clean.
export async function createFindingIssue(
  finding: Finding,
  role: string,
  label: string,
  io: {
    existing(
      foundBy: string,
    ): Promise<{ number: number; body?: string | null }[]>;
    create(input: {
      title: string;
      body: string;
      labels: string[];
    }): Promise<number>;
  },
): Promise<{ number: number }> {
  const foundBy = `found-by-${role}`;
  const print = fingerprint(finding);
  const same = (await io.existing(foundBy)).find(
    (item) => readMarker(item.body) === print,
  );
  if (same) return { number: same.number };
  return {
    number: await io.create({
      title: finding.title.replace(/\s+/g, " ").trim(),
      body: findingBody(finding),
      labels: [label, foundBy],
    }),
  };
}
