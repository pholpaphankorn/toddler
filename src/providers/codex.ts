import { validateUsage, type Reading, type Window } from "../quota.ts";
import type { Defaults, Efforts } from "../config.ts";
import { command, subscriptionEnv } from "../process.ts";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { MachineStore, loginMode } from "../machine.ts";
import { privateHomeAgent } from "../agents.ts";
import {
  skillPaths,
  type AgentRequest,
  type BuiltAgent,
  type LimitSignal,
  type StreamLimit,
} from "./shared.ts";
import { spawn } from "node:child_process";
interface CodexWindow {
  usedPercent: number;
  resetsAt: number | null;
  windowDurationMins?: number;
}
interface CodexBucket {
  limitId?: string;
  normalModelSlug?: string | null;
  primary?: CodexWindow | null;
  secondary?: CodexWindow | null;
}
export interface CodexRateLimits {
  ordinaryUsageAllowed?: boolean | null;
  rateLimits?: CodexBucket;
  rateLimitsByLimitId?: Record<string, CodexBucket>;
}
export function codexUsage(result: CodexRateLimits, now = Date.now()): Reading {
  const bucket =
    result.rateLimitsByLimitId?.codex ??
    (result.rateLimits?.limitId === "codex" ? result.rateLimits : undefined);
  if (!bucket) throw new Error("Codex quota bucket 'codex' was not returned");
  const find = (b: CodexBucket, duration: number): Window | null => {
    const entry = [b.primary, b.secondary].find(
      (w) =>
        w &&
        typeof w.windowDurationMins === "number" &&
        Math.abs(w.windowDurationMins - duration) <= duration * 0.05,
    );
    if (entry && !Number.isFinite(entry.usedPercent))
      throw new Error("Invalid Codex usage percentage");
    return entry
      ? { remainingPercent: 100 - entry.usedPercent, resetsAt: entry.resetsAt }
      : null;
  };
  const weeklyByModel: Record<string, Window> = {};
  for (const [id, b] of Object.entries(result.rateLimitsByLimitId ?? {})) {
    const weekly = find(b, 10080);
    if (id !== "codex" && b.normalModelSlug && weekly)
      weeklyByModel[b.normalModelSlug] = weekly;
  }
  return validateUsage(
    {
      observedAt: now,
      allowed:
        typeof result.ordinaryUsageAllowed === "boolean"
          ? result.ordinaryUsageAllowed
          : null,
      fiveHour: find(bucket, 300),
      weekly: find(bucket, 10080),
      weeklyByModel,
    },
    now,
  );
}
// The login's own home: ~/.codex in host mode, CODEX_HOME otherwise.
export const codexHome = () =>
  process.env.CODEX_HOME ?? join(homedir(), ".codex");
// A sandbox gets the access token only: a second holder of the refresh token would rotate it and break the host login.
export const codexLoginSource = () =>
  loginMode() === "server"
    ? "server login (no source configured)"
    : "host auth.json";
export async function codexAuth(): Promise<string> {
  if (loginMode() === "server")
    throw new Error("Codex is not signed in: no server login source yet");
  const auth = JSON.parse(
    await readFile(join(codexHome(), "auth.json"), "utf8"),
  );
  if (!auth.tokens?.access_token || auth.auth_mode === "apikey") {
    throw new Error("Codex needs a file-backed ChatGPT login; run codex login");
  }
  const { refresh_token: _refresh, ...tokens } = auth.tokens;
  return JSON.stringify({
    auth_mode: "chatgpt",
    tokens,
    last_refresh: auth.last_refresh,
  });
}
// Milliseconds the host access token has left (JWT `exp`), or undefined when unknown.
export async function codexLoginLeft(): Promise<number | undefined> {
  try {
    const auth = JSON.parse(await codexAuth());
    const payload = auth.tokens.access_token.split(".")[1];
    const { exp } = JSON.parse(Buffer.from(payload, "base64url").toString());
    return typeof exp === "number" ? exp * 1000 - Date.now() : undefined;
  } catch {
    return undefined;
  }
}
// Account queries do not start a model turn.
export function codexRpc<T>(
  method: string,
  params: object = {},
  timeoutMs = 12_000,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const child = spawn("codex", ["app-server", "--listen", "stdio://"], {
      env: { ...subscriptionEnv(), CODEX_HOME: codexHome() },
      stdio: ["pipe", "pipe", "ignore"],
    });
    let buffer = "",
      settled = false;
    const finish = (error: Error | null, value?: T) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdin.end();
      child.kill("SIGTERM");
      if (error) reject(error);
      else resolve(value as T);
    };
    const timer = setTimeout(
      () => finish(new Error("Codex account query timed out")),
      timeoutMs,
    );
    const send = (message: object) =>
      child.stdin.write(`${JSON.stringify(message)}\n`);
    child.stdin.on("error", () => {});
    child.on("error", () =>
      finish(new Error("Cannot launch codex app-server")),
    );
    child.on("exit", () =>
      finish(new Error("Codex app-server exited before replying")),
    );
    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk;
      let newline;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        if (message.error)
          return finish(
            new Error(`Codex account query failed (${message.error.code})`),
          );
        if (message.id === 1) {
          send({ method: "initialized", params: {} });
          send({ id: 2, method, params });
        } else if (message.id === 2) finish(null, message.result);
      }
    });
    send({
      id: 1,
      method: "initialize",
      params: {
        clientInfo: { name: "toddler", version: "1.0.0" },
      },
    });
  });
}

export const codexAdapter = (
  readLogin: () => Promise<string> = codexAuth,
  // Host login check: throws when `codex` is not signed in.
  checkLogin: () => Promise<unknown> = () =>
    command("codex", ["login", "status"], { timeout: 30_000 }),
  // The app-server refreshes auth.json in the login's own home; toddler never writes it.
  refresh: () => Promise<unknown> = () =>
    codexRpc("account/read", { refreshToken: true }),
  loginLeft: () => Promise<number | undefined> = codexLoginLeft,
  // Under the machine lock, so two runs never refresh at once.
  lock: <T>(fn: () => Promise<T>) => Promise<T> = (fn) =>
    new MachineStore().withLock(fn),
) => ({
  // With minLeftMs, a login that already has that much left (renewed by another run while this one waited for the lock) is not refreshed again.
  async renewLogin(minLeftMs?: number): Promise<boolean> {
    return lock(async () => {
      if (minLeftMs !== undefined) {
        const left = await loginLeft();
        if (left !== undefined && left >= minLeftMs) return true;
      }
      return refresh().then(
        () => true,
        () => false,
      );
    }).catch(() => false);
  },
  readUsage: async (config: Defaults): Promise<Reading> =>
    codexUsage(
      await codexRpc<CodexRateLimits>(
        "account/rateLimits/read",
        {},
        config.quotaTimeoutMs,
      ),
    ),
  login: readLogin,
  checkLogin: async (): Promise<void> => void (await checkLogin()),
  loginLeft,
  // codex exec stops its shell commands on SIGINT, its only handler.
  stopSignal: "SIGINT" as NodeJS.Signals,
  async buildAgent({
    sandcastle,
    model,
    effort,
  }: AgentRequest): Promise<BuiltAgent> {
    return {
      setupCommand:
        'mkdir -p "$HOME/.codex" && (umask 077; cat > "$HOME/.codex/auth.json")',
      setupStdin: await readLogin(),
      agent: privateHomeAgent(
        sandcastle.codex(model, {
          captureSessions: false,
          effort: effort as Efforts["codex"],
        }),
        { clear: "CLAUDE_CODE_OAUTH_TOKEN" },
      ),
    };
  },
  version: () => command("codex", ["--version"]),
  signIn: { command: "codex", status: ["login", "status"], login: ["login"] },
  modelMatches: (label: string, model: string) =>
    label.toLowerCase() === model.toLowerCase(),
  limitSignal(line: string, now = Date.now()): LimitSignal | undefined {
    let event: any;
    try {
      event = JSON.parse(line);
    } catch {
      return undefined;
    }
    const text = event?.type === "error" ? String(event.message ?? "") : "";
    if (!/You[’']ve hit your usage limit/.test(text)) return undefined;
    const when = /try again at (.+?)\.(?:\s|$)/i.exec(text)?.[1];
    let resetsAt: number | undefined;
    if (when) {
      const clock = /^(\d{1,2}):(\d{2}) (AM|PM)$/i.exec(when);
      if (clock) {
        // Codex prints the bare time only for today, local.
        const date = new Date(now);
        date.setHours(
          (Number(clock[1]) % 12) + (clock[3].toUpperCase() === "PM" ? 12 : 0),
          Number(clock[2]),
          0,
          0,
        );
        resetsAt = date.getTime();
      } else
        resetsAt = new Date(
          when.replace(/(\d)(st|nd|rd|th),/, "$1,"),
        ).getTime();
      if (!Number.isFinite(resetsAt) || resetsAt! <= now) resetsAt = undefined;
    }
    return { resetsAt };
  },
  streamQuota: false as boolean,
  streamLimit: (_line: string): StreamLimit | undefined => undefined,
  loginSignal(line: string): boolean {
    let event: any;
    try {
      event = JSON.parse(line);
    } catch {
      return false;
    }
    const text =
      event?.type === "error"
        ? String(event.message ?? "")
        : event?.type === "turn.failed"
          ? String(event.error?.message ?? "")
          : "";
    return /Your access token could not be refreshed/.test(text);
  },
  limitModel: (_type: string | undefined, _model: string): string | undefined =>
    undefined,
  skillLoadLine(names: string[], index?: Map<string, string>): string {
    const paths = skillPaths(names, index);
    return paths.length
      ? `\nLoad these skills: ${names.map((name, i) => `[$${name}](${paths[i]})`).join(" ")}\n`
      : "";
  },
  doctorChecks(models: string[]): [string, () => Promise<string>][] {
    return [
      [
        "Codex requested models",
        async () => {
          const response = await codexRpc<{ data: { model: string }[] }>(
            "model/list",
            { limit: 100 },
          );
          const names = response.data.map((entry) => entry.model);
          const missing = models.filter((name) => !names.includes(name));
          if (missing.length)
            throw new Error(
              `Not advertised by this account/CLI: ${missing.join(", ")}`,
            );
          return models.join(", ");
        },
      ],
    ];
  },
  doctorNotes(_models: string[]): string[] {
    return [];
  },
});
