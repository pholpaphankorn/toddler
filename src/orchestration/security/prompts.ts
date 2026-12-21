// Owns the text a security session is given. Every prompt passes the vault, so private details cannot reach a model.
import type { Alert, SecurityDue } from "./scan.ts";
import type { PrivateVault } from "./disclosure.ts";
import { FINDINGS_TAG } from "../../domain/findings/index.ts";
import { CHARTER } from "./charter.ts";
import { joinPrompts, prompt } from "../../infrastructure/utils/index.ts";

const rules = () =>
  joinPrompts(
    [
      prompt("security/instructions"),
      prompt("security/rules", { findingsTag: FINDINGS_TAG }),
    ],
    "\n",
  );

export function securityPrompt(due: SecurityDue, vault: PrivateVault) {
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
  return vault.guard(joinPrompts([rules(), body], "\n\n", "\n"));
}

export const redTeamPrompt = (scratch: string, vault: PrivateVault) =>
  vault.guard(
    joinPrompts(
      [rules(), prompt("security/rules#red-team", { scratch })],
      "\n\n",
      "\n",
    ),
  );
