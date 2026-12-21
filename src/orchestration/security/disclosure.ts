// Owns where a security finding may go: public tracker, an adult hand-off with no details, or a private advisory draft / gitignored local file. Leaves the tracker write to the shared gate.
import { forgeFacts, type ForgeKind } from "../../adapters/forge/index.ts";
import { createHash } from "node:crypto";
import type { Finding } from "../../domain/findings/index.ts";
import type { Prompt } from "../../infrastructure/utils/index.ts";

// How a detail can appear in a log: as written, and inside the JSON of the session's findings block.
const forms = (text: string) => [text, JSON.stringify(text).slice(1, -1)];
const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// What the vault holds of each private finding, and where it applies:
// - Free text (title, behaviour, evidence, repro, expected quote, steps, acceptance, decision), a line at a time: refused as model input and masked in logs. Lines under 12 characters are too generic to refuse.
// - File and symbol: masked in logs only, as whole names. Later prompts carry changed paths and scanner alerts that may name them, so refusing them would stop those prompts.
// - Kind, severity and rule name: not held. They say what sort of flaw it is, not where it is or how to reach it.
export class PrivateVault {
  private pieces = new Set<string>();
  private names = new Set<string>();
  add(finding: Finding) {
    for (const part of [
      finding.title,
      finding.actual,
      finding.evidence,
      finding.repro,
      finding.expected.quote,
      ...finding.steps,
      ...(finding.acceptance ?? []),
      finding.decision?.question,
      ...(finding.decision?.options ?? []),
      finding.decision?.recommendation,
    ])
      for (const line of (part ?? "").split(/\r?\n/))
        if (line.trim().length >= 12) this.pieces.add(line.trim());
    // A one- or two-letter name says nothing about the flaw, but masking it would blank ordinary words all through the log.
    for (const name of [finding.fingerprint.file, finding.fingerprint.symbol])
      if (name.trim().length >= 3) this.names.add(name.trim());
  }
  // Learns what earlier runs stored in the local file (one JSON finding per line), so a later run guards it too.
  load(text: string) {
    for (const line of text.split("\n"))
      try {
        this.add(JSON.parse(line));
      } catch {}
  }
  // Throws before the text can reach a model.
  guard(text: Prompt): Prompt {
    if ([...this.pieces].some((p) => text.includes(p)))
      throw new Error("Private vulnerability details may not enter a prompt");
    return text;
  }
  redact(text: string): string {
    const masks = [
      ...[...this.pieces].flatMap(forms).map((p) => ({ p, re: literal(p) })),
      // Whole names only: parseBlob masks parseBlob( and src/blob.ts masks ./src/blob.ts:12, but not parseBlobs or src/blob.tsx.
      ...[...this.names]
        .flatMap(forms)
        .map((p) => ({ p, re: `(?<![\\w$])${literal(p)}(?![\\w$])` })),
    ];
    if (!masks.length) return text;
    // One pass, longest first: a line is masked whole before a shorter detail inside it could split it and leave the rest.
    masks.sort((a, b) => b.p.length - a.p.length);
    return text.replace(
      new RegExp(masks.map((m) => m.re).join("|"), "g"),
      "[private]",
    );
  }
}

// Only a finding that says it is not private, and is a published vulnerability or plain hardening, may be public.
export const isPublic = (finding: Finding) =>
  finding.private === false &&
  ["public-vulnerability", "hardening"].includes(finding.kind);

// Private advisories exist on GitHub only; GitLab and local files have none.
export const advisoriesSupported = (forge: ForgeKind) =>
  forgeFacts[forge].advisories;

const ID = (finding: Finding) =>
  createHash("sha256")
    .update(JSON.stringify(finding.fingerprint))
    .digest("hex")
    .slice(0, 12);

// The adult hands-on issue that stands for a private disclosure: it says a person is needed and nothing else.
export function handoff(finding: Finding, advisory: boolean): Finding {
  return {
    title: "A private security disclosure needs a person",
    kind: "security-handoff",
    severity: "unknown",
    fingerprint: {
      role: "security",
      rule: "private-disclosure",
      file: ".sandcastle/security",
      symbol: ID(finding),
    },
    steps: [
      advisory
        ? "Create or manage the private security advisory with forge access."
        : "Arrange private disclosure by hand; this forge has no private advisory.",
    ],
    expected: {
      path: "AGENTS.md",
      quote: "A person handles private disclosure.",
    },
    actual: "A private disclosure needs a person.",
    environment: finding.environment,
    evidence: "Details are held privately and are not recorded here.",
    acceptance: ["A person has handled the private disclosure."],
    handsOn: true,
    adult: true,
    askBefore: "none",
  };
}

export interface Destinations {
  advisories: boolean;
  // The gitignored local file; undefined means there is nowhere safe to keep details.
  file: string;
  isIgnored: (file: string) => boolean;
  append: (file: string, text: string) => void;
  vault: PrivateVault;
}

export interface Routed {
  // Public findings and generic hand-offs, ready for the shared gate.
  shared: Finding[];
  // Set when a person must act before the loop goes on. Holds no details.
  stop?: string;
}

// One JSON finding per line: a person prepares the advisory from it, and the vault reads it back in later runs.
const draft = (finding: Finding) => `${JSON.stringify(finding)}\n`;

export function routeSecurity(findings: Finding[], to: Destinations): Routed {
  const shared: Finding[] = [];
  let stop: string | undefined;
  for (const finding of findings) {
    if (isPublic(finding)) {
      shared.push(finding);
      continue;
    }
    to.vault.add(finding);
    if (!to.isIgnored(to.file)) {
      // Nowhere safe: keep nothing, stop.
      stop = `Private security details cannot be stored: ${to.file} is not gitignored. A person must arrange private disclosure.`;
      continue;
    }
    to.append(to.file, draft(finding));
    shared.push(handoff(finding, to.advisories));
    if (!to.advisories)
      stop = `Private disclosure is unavailable on this forge; details are in ${to.file}. A person must arrange private disclosure.`;
  }
  return { shared, stop };
}
