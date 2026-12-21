// Owns the tracker parts GitHub and GitLab share: filing a finding through the forge's issue calls, closing won't-fix follow-ups, and the answers a forge gives for the parts it has no use for; leaves each forge's issue calls to its tracker file.
import {
  closeWontfixFollowUps,
  createFindingIssue,
  type FindingIo,
  type Tracker,
} from "../tracker/index.ts";
import { type Config } from "../../domain/config/index.ts";

export function sharedTrackerParts(
  config: Config,
  findingIo: FindingIo,
): Pick<
  Tracker,
  | "readFrom"
  | "drafts"
  | "discardFinding"
  | "markFindingPending"
  | "close"
  | "writeFinding"
  | "closeWontfixFollowUps"
  | "requestReference"
  | "branch"
> {
  return {
    readFrom: async () => undefined,
    drafts: async () => [],
    discardFinding: async () => undefined,
    markFindingPending: async () => undefined,
    close: async () => undefined,
    writeFinding: async (finding, role, label) => {
      const made = await createFindingIssue(
        finding,
        role,
        label === "adult" ? config.adultLabel : config.issueLabel,
        findingIo,
        config.issueLabel,
        label === "adult",
      );
      return {
        number: made.followUp ?? made.number,
        landed: "applied" as const,
      };
    },
    closeWontfixFollowUps: (role?: string) =>
      closeWontfixFollowUps(role, findingIo),
    requestReference: (issue) => ({
      ref: `#${issue.number}`,
      closes: `Closes #${issue.number}\n\n`,
    }),
    branch: (number) => `toddler/issue-${number}`,
  };
}
