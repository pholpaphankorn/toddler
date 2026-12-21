// Owns verifying a sha in a fresh sandbox with no agent, and its failure output; leaves when a stage verifies and what the landing does with it to the Stage and Landing.
import { join } from "node:path";
import type { Config } from "../../domain/config/index.ts";
import type { Clock } from "../scheduler/index.ts";
import { verifyTail } from "../../infrastructure/utils/index.ts";
import { CommandTimedOut, InstallTimedOut } from "./errors.ts";
import {
  createSandbox,
  discardSandbox,
  exec,
  joined,
  type SandboxHost,
} from "./sandbox.ts";
import type { Verified } from "./index.ts";

export interface VerifyDeps {
  host: SandboxHost;
  config: Config;
  root: string;
  clock: Clock;
}

export async function verifySha(
  deps: VerifyDeps,
  job: { number: number },
  sha: string,
  signal: AbortSignal,
  ready: () => Promise<boolean>,
): Promise<Verified> {
  const { config } = deps;
  if (!config.verify.trim()) return { passed: true };
  // A timed-out install is retried in a fresh sandbox: the hung one is closed first, so two installs never share a worktree.
  for (let attempt = 1; ; attempt++) {
    if (!(await ready())) throw new Error("Verification cancelled");
    try {
      return await verifyOnce(deps, job, sha, signal);
    } catch (error) {
      if (!(error instanceof InstallTimedOut)) throw error;
      if (attempt >= 3 || signal.aborted) throw error.timeout;
    }
  }
}
async function verifyOnce(
  deps: VerifyDeps,
  job: { number: number },
  sha: string,
  signal: AbortSignal,
): Promise<Verified> {
  const { config, host } = deps;
  const branch = `toddler/verify-${job.number}-${sha.slice(0, 12)}`;
  const log = join(
    deps.root,
    ".sandcastle/logs",
    `issue-${job.number}-verify-${deps.clock.now()}.log`,
  );
  const sandbox = await createSandbox(host, branch, sha);
  try {
    if (config.install.trim()) {
      try {
        if (
          (await exec(host, sandbox, config.install, signal, { log })).exitCode
        )
          throw new Error(`Sandbox install failed: ${config.install}`);
      } catch (error) {
        if (error instanceof CommandTimedOut) throw new InstallTimedOut(error);
        throw error;
      }
    }
    // A hung verify is a failed one: the landing queue behind it moves.
    const { exitCode, stdout, stderr } = await exec(
      host,
      sandbox,
      config.verify,
      signal,
      { log },
    ).catch((error) => {
      if (!(error instanceof CommandTimedOut)) throw error;
      return {
        exitCode: 1,
        stdout: error.tail,
        stderr: `\n${error.message}`,
      };
    });
    return exitCode
      ? { passed: false, output: verifyTail(joined(stdout, stderr)) }
      : { passed: true };
  } finally {
    await discardSandbox(host, sandbox, job.number, branch, "verify");
  }
}
