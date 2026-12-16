// Owns the Codex ProviderAdapter that the providers table uses; leaves login, RPC and usage parsing to sibling files.
import type { Reading } from "../../quota/index.ts";
import type { Defaults, Efforts } from "../../config/index.ts";
import { command } from "../../process.ts";
import { MachineStore, loginMode } from "../../machine.ts";
import { privateHomeAgent } from "../../sandbox/index.ts";
import {
  skillPaths,
  type AgentRequest,
  type BuiltAgent,
  type StreamLimit,
} from "../shared.ts";
import type { LimitSignal } from "../adapter.ts";
import { codexUsage, type CodexRateLimits } from "./usage.ts";
import { codexAuth, codexLoginLeft } from "./login.ts";
import { codexRpc } from "./rpc.ts";
export const codexAdapter = (
  readLogin: () => Promise<string> = codexAuth,
  // Host login check: throws when `codex` is not signed in.
  checkLogin: () => Promise<unknown> = () =>
    loginMode() === "server"
      ? codexAuth()
      : command("codex", ["login", "status"], { timeout: 30_000 }),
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
  signIn: {
    command: "codex",
    status: ["login", "status"],
    login: ["login"],
    // What to tell the user when the login stops a run: server mode signs into the toddler home.
    stopCommand: (): string =>
      loginMode() === "server" ? "toddler login codex" : "codex login",
  },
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
export * from "./login.ts";
