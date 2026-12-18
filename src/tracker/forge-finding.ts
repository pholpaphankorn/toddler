// Owns turning a finding into a forge issue (labels, body, fingerprint marker); leaves the API calls to each forge.
import { createHash } from "node:crypto";
import type { Finding } from "./index.ts";

import {
  DECISION_MARKER,
  decisionText,
  findingNotes,
  followUpMarker,
  followUpText,
  norm,
  readFollowUp,
} from "../findings/index.ts";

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
    ...(finding.decision
      ? [DECISION_MARKER, decisionText(finding.decision)]
      : []),
    ...findingNotes(finding),
    `<!-- toddler-finding: ${fingerprint(finding)} -->`,
  ].join("\n\n");

export interface FindingIo {
  // Without `foundBy`, every issue of every role.
  existing(foundBy?: string): Promise<
    {
      number: number;
      body?: string | null;
      // Closed as won't fix.
      wontfix?: boolean;
      open?: boolean;
    }[]
  >;
  create(input: {
    title: string;
    body: string;
    labels: string[];
  }): Promise<number>;
  // Makes `follower` wait on `blocker`: the forge's own blocked-by edge.
  block?(follower: number, blocker: number): Promise<void>;
  close?(number: number): Promise<void>;
}

// Creates the issue once: an issue the role already filed with this fingerprint is returned instead of a second one.
// A decision finding is an adult decision issue plus a toddler follow-up blocked by it (`followLabel`); each is created once.
// A failed read or write throws and creates nothing more, so a retry starts clean.
export async function createFindingIssue(
  finding: Finding,
  role: string,
  label: string,
  io: FindingIo,
  followLabel = "toddler",
  // Whether the label means an adult decision issue; a configured adult label may be any text.
  adult = label === "adult",
): Promise<{ number: number; followUp?: number }> {
  // Only an adult decision issue carries a decision; any other label writes a plain issue.
  if (!adult) finding = { ...finding, decision: undefined };
  const foundBy = `found-by-${role}`;
  const print = fingerprint(finding);
  const items = await io.existing(foundBy);
  const same = items.find((item) => readMarker(item.body) === print);
  const number =
    same?.number ??
    (await io.create({
      title: finding.title.replace(/\s+/g, " ").trim(),
      body: findingBody(finding),
      labels: [label, foundBy],
    }));
  if (!finding.decision) {
    for (const blocker of finding.blockedBy ?? [])
      await io.block?.(number, blocker);
    return { number };
  }
  let followUp = items.find(
    (item) => readFollowUp(item.body) === number,
  )?.number;
  if (followUp === undefined) {
    followUp = await io.create({
      title: `Build: ${finding.title}`.replace(/\s+/g, " ").trim(),
      body: [
        followUpText(`#${number}`),
        `## Acceptance criteria\n\n${finding.acceptance.map((a) => `- [ ] ${a}`).join("\n")}`,
        followUpMarker(number),
      ].join("\n\n"),
      labels: [followLabel, foundBy],
    });
  }
  // Always linked: a retry after a failed block call still blocks the follow-up (io.block is idempotent).
  await io.block?.(followUp, number);
  for (const blocker of finding.blockedBy ?? [])
    await io.block?.(followUp, blocker);
  return { number, followUp };
}

// Closes the follow-up of every decision a person closed as won't fix; without a role, for every role.
export async function closeWontfixFollowUps(
  role: string | undefined,
  io: Pick<FindingIo, "existing" | "close">,
): Promise<number[]> {
  const items = await io.existing(role && `found-by-${role}`);
  const dropped = new Set(
    items.filter((i) => i.open === false && i.wontfix).map((i) => i.number),
  );
  const closed: number[] = [];
  for (const item of items) {
    const decision = readFollowUp(item.body);
    if (
      item.open !== false &&
      decision !== undefined &&
      dropped.has(decision)
    ) {
      await io.close?.(item.number);
      closed.push(item.number);
    }
  }
  return closed;
}
