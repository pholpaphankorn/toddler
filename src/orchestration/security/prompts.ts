// Owns the text a security session is given. Every prompt passes the vault, so private details cannot reach a model.
import type { Alert, SecurityDue } from "./scan.ts";
import type { PrivateVault } from "./disclosure.ts";
import { FINDINGS_TAG } from "../../domain/findings/index.ts";
import { CHARTER } from "./charter.ts";
import {
  joinPrompts,
  prompt,
  type Prompt,
} from "../../infrastructure/utils/index.ts";

// own is the project's own instructions (roles.security.prompt), which take the place of the bundled ones.
const rules = (own: Prompt | undefined) =>
  joinPrompts(
    [
      own ?? prompt("security/instructions"),
      prompt("security/rules", { findingsTag: FINDINGS_TAG }),
    ],
    "\n",
  );

export function securityPrompt(
  own: Prompt | undefined,
  due: SecurityDue,
  vault: PrivateVault,
) {
  const body =
    due.reason === "findings"
      ? prompt("security/rules#alerts", {
          alerts: due.alerts.map((a: Alert) => `- ${a.message}`).join("\n"),
        })
      : due.reason === "sensitive"
        ? prompt("security/rules#sensitive", {
            files: due.files.map((f) => `- ${f}`).join("\n"),
          })
        : prompt("security/rules#threat-model", {
            charter: Object.entries(CHARTER)
              .map(
                ([c, r]) =>
                  `- ${c}: sent to providers ${r.toProvider ? "yes" : "no"}; retention: ${r.retention}`,
              )
              .join("\n"),
          });
  return vault.guard(joinPrompts([rules(own), body], "\n\n", "\n"));
}

export const redTeamPrompt = (
  own: Prompt | undefined,
  scratch: string,
  vault: PrivateVault,
) =>
  vault.guard(
    joinPrompts(
      [rules(own), prompt("security/rules#red-team", { scratch })],
      "\n\n",
      "\n",
    ),
  );
