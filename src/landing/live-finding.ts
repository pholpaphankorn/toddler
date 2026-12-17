import {
  applyCaps,
  dedupeFinding,
  labelFinding,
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
          },
        ]
      : [];

  if (liveFindings.length || deps.state.heldFindings?.length)
    try {
      const known = (await deps.tracker.knownIssues?.()) ?? [];
      const finding = liveFindings[0] ?? deps.state.heldFindings![0]!.finding;
      const duplicate = dedupeFinding(finding, known, deps.state, deps.now());
      const label = labelFinding(
        finding,
        () => undefined,
        deps.config.askPaths,
      );
      const fresh =
        duplicate.action === "skip" || !liveFindings.length
          ? []
          : [
              {
                finding,
                labels: [
                  label.label === "ask" ? ("adult" as const) : label.label,
                ],
              },
            ];
      const admitted = applyCaps(
        deps.state,
        fresh,
        known,
        deps.config,
        deps.now(),
        deps.runId,
      );
      for (const candidate of admitted) {
        const item = {
          ...candidate.finding,
          expected: candidate.finding.expected.quote,
          actual: `${candidate.finding.actual}\n\n${fence(candidate.finding.evidence)}`,
          ...(duplicate.action === "regression"
            ? { regressionOf: duplicate.of }
            : {}),
        };
        try {
          if (deps.tracker.createFinding) {
            await deps.tracker.closeWontfixFollowUps?.("testing");
            await deps.tracker.createFinding(
              item,
              "testing",
              candidate.labels[0]!,
            );
          } else if (deps.tracker.writeFinding) {
            const { delivered } = await landFinding(
              {
                tracker: deps.tracker,
                forge: deps.forge,
                config: deps.config,
              },
              item,
              "testing",
              candidate.labels[0]!,
              liveBranch,
              signal,
            );
            if (delivered.state !== "landed" && delivered.state !== "waiting")
              throw new Error(
                `Could not land live test finding: ${delivered.state}`,
              );
          }
        } catch (error) {
          (deps.state.heldFindings ??= []).push(candidate);
          deps.state.filedFindings?.splice(-candidate.labels.length);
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
        const label = labelFinding(
          liveFindings[0]!,
          () => undefined,
          deps.config.askPaths,
        ).label;
        (deps.state.heldFindings ??= []).push({
          finding: liveFindings[0]!,
          labels: [label === "ask" ? "adult" : label],
        });
      }
      deps.save();
    }
  return liveFindings;
}
