// Owns one agent run in a sandbox: its streamed output, completion grace and limit lines; leaves the checks before and after it to the Stage.
import { randomUUID } from "node:crypto";
import type { AgentProvider } from "@ai-hero/sandcastle";
import type { Provider, Role } from "../../domain/config/index.ts";
import type { ProviderAdapters } from "../../adapters/providers/index.ts";
import type { LimitSignal } from "../../adapters/providers/index.ts";
import type { StreamLimit } from "../../adapters/providers/index.ts";
import type { Clock } from "../scheduler/index.ts";
import type { Prompt } from "../../infrastructure/utils/index.ts";
import { FINDINGS_TAG } from "../../domain/findings/index.ts";
import { REVIEW_TAG } from "../../domain/review/index.ts";
import { StageFailure } from "./errors.ts";

// The line an implementation session ends with; the implementation rules take it from here.
export const IMPLEMENTATION_DONE = "SANDCASTLE_IMPLEMENTATION_COMPLETE";
import type { Sandbox } from "./sandbox.ts";

// The token counts and context size the agent reported, under the names the timing history keeps.
export function usageOf(result: unknown): Record<string, number> | undefined {
  const last = (
    result as {
      iterations?: {
        usage?: Record<string, number>;
        contextWindow?: { tokens: number; limit?: number };
      }[];
    }
  ).iterations?.at(-1);
  if (!last?.usage && !last?.contextWindow) return undefined;
  const { usage, contextWindow } = last;
  return {
    ...(usage && {
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cacheCreationInputTokens: usage.cacheCreationInputTokens,
      cacheReadInputTokens: usage.cacheReadInputTokens,
    }),
    ...(contextWindow && {
      contextTokens: contextWindow.tokens,
      ...(contextWindow.limit !== undefined && {
        contextLimit: contextWindow.limit,
      }),
    }),
  };
}

export interface AgentRunRequest {
  agent: AgentProvider;
  adapter: ProviderAdapters[Provider];
  sandbox: Sandbox;
  prompt: Prompt;
  role: Role;
  job: { number: number };
  provider: Provider;
  log: string;
  signal: AbortSignal;
  seen: { log?: string; limit?: LimitSignal; login?: boolean };
  clock: Clock;
  completionGraceMs: number;
  recordStream?: (
    provider: Provider,
    limits: StreamLimit[],
  ) => Promise<void> | undefined;
}

export async function runAgent({
  agent,
  adapter,
  sandbox,
  prompt,
  role,
  job,
  provider,
  log,
  signal,
  seen,
  clock,
  completionGraceMs,
  recordStream,
}: AgentRunRequest) {
  let usage: Record<string, number> | undefined;
  let result;
  const completion = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let output = "";
  let finalOutput = "";
  let finish!: (result: { stdout: string }) => void;
  const completed = new Promise<{ stdout: string }>((resolve) => {
    finish = resolve;
  });
  const observedAgent = {
    ...agent,
    parseStreamLine: (line: string) => {
      const parsed = agent.parseStreamLine(line);
      for (const part of parsed) {
        if (part.type !== "text" && part.type !== "result") continue;
        const text = part.type === "text" ? part.text : part.result;
        if (part.type === "text") output += text;
        else finalOutput = text;
        const found =
          role === "review"
            ? text.includes(`</${REVIEW_TAG}>`)
            : role === "testing" ||
                role === "security" ||
                role === "refactoring"
              ? text.includes(`</${FINDINGS_TAG}>`)
              : new RegExp(`(?:^|\\n)${IMPLEMENTATION_DONE}(?:\\r?\\n|$)`).test(
                  text,
                );
        if (found && !timer) {
          timer = setTimeout(() => {
            finish({ stdout: finalOutput || output });
          }, completionGraceMs);
        }
      }
      return parsed;
    },
  };
  const streamed = new Map<string, StreamLimit>();
  try {
    const running = sandbox.run({
      agent: observedAgent,
      prompt,
      maxIterations: 1,
      // Sandcastle 0.14 matches substrings and restarts its timer on every line.
      completionSignal: randomUUID(),
      name: `issue-${job.number}-${provider}-${role}`,
      signal: AbortSignal.any([signal, completion.signal]),
      logging: {
        type: "file",
        path: log,
        onAgentStreamEvent: (event) => {
          const limit =
            event.type === "raw" && adapter.streamQuota
              ? adapter.streamLimit(event.line)
              : undefined;
          if (limit) streamed.set(limit.type, limit);
          const found =
            event.type === "raw"
              ? adapter.limitSignal(event.line, clock.now())
              : undefined;
          if (event.type === "raw" && adapter.loginSignal(event.line))
            seen.login = true;
          if (
            found &&
            (!seen.limit || (!seen.limit.resetsAt && found.resetsAt))
          )
            seen.limit = found;
        },
      },
    });
    result = await Promise.race([running, completed]);
    usage = usageOf(result);
  } catch (error) {
    const failed = new StageFailure(
      (error as Error).message,
      log,
      seen.limit,
      true,
    );
    failed.login = seen.login;
    failed.agentFailed = true;
    (failed as NodeJS.ErrnoException).code = (
      error as NodeJS.ErrnoException
    ).code;
    throw failed;
  } finally {
    if (timer) clearTimeout(timer);
    if (adapter.streamQuota && (streamed.size || result))
      await recordStream?.(provider, [...streamed.values()])?.catch(() => {});
  }
  return { result, usage, completion };
}
