// Owns delivering a testing session's live findings: the caps, dedupe and labels, then landing each one; leaves the finding's shape to findings/ and following a request to follow.ts.
import {
  applyCaps,
  candidateFor,
  dedupeFinding,
  norm,
  labelFinding,
  type ReadBase,
  type Finding,
} from "../findings/index.ts";
import { fence } from "../logtail.ts";
import { landFinding } from "./index.ts";
import type { State } from "../jobs.ts";
import type { Config } from "../config/index.ts";
import type { Tracker } from "../tracker/index.ts";
import type { Forge } from "../forge/index.ts";

export async function deliverLiveFinding(
  deps: {
    state: State;
    tracker: Tracker;
    config: Config;
    forge: Forge;
    now: () => number;
    runId: string;
    save: () => void;
    // Findings a testing session returned, already shape-checked and replayed.
    agent?: Finding[];
    // Reads a file as it is on the base commit, for the labelling rule.
    read?: ReadBase;
    // Called with the role once per issue written.
    wrote?: (role: string) => void;
    // The role the issues are filed under; testing when absent.
    role?: string;
  },
  live: { passed: boolean; tail: string } | undefined,
  liveBase: string,
  liveBranch: string,
  signal: AbortSignal,
) {
  const liveFindings: Finding[] =
    live && !live.passed
      ? [
          {
            title: "Live test failed",
            kind: "bug",
            severity: "unknown",
            fingerprint: {
              role: "testing",
              rule: "live-test",
              file: ".sandcastle/config.json",
              symbol: "liveTest",
            },
            steps: ["Run the configured live test on the landed base."],
            expected: {
              path: ".sandcastle/config.json",
              quote: "The live test succeeds.",
            },
            actual: "The configured live test did not succeed.",
            environment: {
              commit: liveBase,
              node: process.version,
              git: "host",
              macos: process.platform,
            },
            evidence:
              live.tail.split("\n").slice(-40).join("\n").trim() ||
              "The command produced no output.",
            acceptance: ["The live test succeeds on the landed base."],
            handsOn: false,
            adult: false,
            askBefore: "none",
            // Used only when askPaths covers the config file: a person then picks how it is fixed.
            decision: {
              question: "How should the failing live test be fixed?",
              options: [
                "Fix the code the live test exercises.",
                "Change the live test or its configuration.",
              ],
              recommendation: "Fix the code the live test exercises.",
            },
          },
        ]
      : [];

  // A decision a person closed as won't fix closes its follow-up on every pass, for every role, not only when a finding is written.
  try {
    await deps.tracker.closeWontfixFollowUps?.();
  } catch (error) {
    console.error(
      `[finder] closing won't-fix follow-ups failed: ${(error as Error).message}`,
    );
  }
  const all = [...liveFindings, ...(deps.agent ?? [])];
  if (all.length || deps.state.heldFindings?.length)
    try {
      const known = (await deps.tracker.knownIssues?.()) ?? [];
      const fresh = [];
      for (const finding of all) {
        if (
          dedupeFinding(finding, known, deps.state, deps.now()).action ===
          "skip"
        )
          continue;
        try {
          fresh.push(
            candidateFor(
              finding,
              labelFinding(
                finding,
                deps.read ?? (() => undefined),
                deps.config.askPaths,
              ),
            ),
          );
        } catch (error) {
          console.error(
            `[finder] dropped a finding: ${(error as Error).message}`,
          );
        }
      }
      const admitted = applyCaps(
        deps.state,
        fresh,
        known,
        deps.config,
        deps.now(),
        deps.runId,
      );
      const written = new Map<string, number>();
      for (const [index, candidate] of admitted.entries()) {
        const duplicate = dedupeFinding(
          candidate.finding,
          known,
          deps.state,
          deps.now(),
        );
        // A blocker is a sibling written earlier in this call or an open issue with that title; one that is neither is gone, so this issue is not written with a false link.
        const blockedBy: number[] = [];
        let unresolved: string | undefined;
        for (const title of candidate.finding.blockedBy ?? []) {
          const number =
            written.get(norm(title)) ??
            known.find(
              (i) => i.state === "open" && norm(i.title) === norm(title),
            )?.number;
          if (number === undefined) unresolved = title;
          else blockedBy.push(number);
        }
        if (unresolved !== undefined) {
          console.error(
            `[finder] dropped "${candidate.finding.title}": its blocker "${unresolved}" was not written`,
          );
          continue;
        }
        const item = {
          ...candidate.finding,
          blockedBy,
          expected: candidate.finding.expected.quote,
          actual: `${candidate.finding.actual}\n\n${fence(candidate.finding.evidence)}`,
          ...(duplicate.action === "regression"
            ? { regressionOf: duplicate.of }
            : {}),
        };
        try {
          if (deps.tracker.createFinding) {
            const made = await deps.tracker.createFinding(
              item,
              deps.role ?? "testing",
              candidate.labels[0]!,
            );
            written.set(norm(item.title), made.followUp ?? made.number);
            deps.wrote?.(deps.role ?? "testing");
          } else if (deps.tracker.writeFinding) {
            const { delivered, number } = await landFinding(
              {
                tracker: deps.tracker,
                forge: deps.forge,
                config: deps.config,
              },
              item,
              deps.role ?? "testing",
              candidate.labels[0]!,
              liveBranch,
              signal,
            );
            if (delivered.state !== "landed" && delivered.state !== "waiting")
              throw new Error(
                `Could not land live test finding: ${delivered.state}`,
              );
            written.set(norm(item.title), number);
            deps.wrote?.(deps.role ?? "testing");
          }
        } catch (error) {
          const unwritten = admitted.slice(index);
          (deps.state.heldFindings ??= []).push(...unwritten);
          deps.state.filedFindings?.splice(
            -unwritten.reduce((sum, one) => sum + one.labels.length, 0),
          );
          throw error;
        }
      }
      deps.save();
    } catch (error) {
      console.error(
        `[finder] live test finding delivery failed: ${(error as Error).message}`,
      );
      if (
        liveFindings.length &&
        !(deps.state.heldFindings ?? []).some(
          (candidate) => candidate.finding.fingerprint.rule === "live-test",
        )
      ) {
        (deps.state.heldFindings ??= []).push(
          candidateFor(
            liveFindings[0]!,
            labelFinding(
              liveFindings[0]!,
              () => undefined,
              deps.config.askPaths,
            ),
          ),
        );
      }
      for (const finding of deps.agent ?? []) {
        try {
          const print = JSON.stringify(finding.fingerprint);
          if (
            (deps.state.heldFindings ?? []).some(
              (held) => JSON.stringify(held.finding.fingerprint) === print,
            )
          )
            continue;
          (deps.state.heldFindings ??= []).push(
            candidateFor(
              finding,
              labelFinding(
                finding,
                deps.read ?? (() => undefined),
                deps.config.askPaths,
              ),
            ),
          );
        } catch {
          // A finding that cannot be labelled cannot be held either.
        }
      }
      deps.save();
    }
  return liveFindings;
}
