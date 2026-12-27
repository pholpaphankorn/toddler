// Owns the Codex ProviderAdapter that the providers table uses; leaves login, RPC and usage parsing to sibling files.
import { homedir } from "node:os";
import { join } from "node:path";
import {
  joinPrompts,
  prompt,
  type Prompt,
  type Reading,
} from "../../../infrastructure/utils/index.ts";
import type { Defaults, Efforts } from "../../../domain/config/index.ts";
import { command } from "../../../infrastructure/utils/index.ts";
import {
  MachineStore,
  loginMode,
} from "../../../infrastructure/utils/index.ts";
import { privateHomeAgent } from "../../../infrastructure/sandbox/index.ts";
import {
  skillPaths,
  type AgentRequest,
  type BuiltAgent,
  type StreamLimit,
} from "../shared.ts";
import type { LimitSignal, ProviderAdapter } from "../adapter.ts";
import { codexUsage, type CodexRateLimits } from "./usage.ts";
import { codexAuth, codexLoginLeft, codexServerSetup } from "./login.ts";
import { codexRpc } from "./rpc.ts";
// Runs inside a sandbox with the login on stdin. A command run on the host by a
// fake sandbox must not reach the account's own ~/.codex/auth.json, so it
// refuses the account's home, and it replaces the file only with a non-empty
// login, by rename, so no failure leaves it empty or half written. A subshell,
// so `skill links && <this>` gates the whole script, not its first line.
export const codexSetupCommand = `(\n${[
  "real=$(perl -e 'print((getpwuid($<))[7])' 2>/dev/null)",
  'if [ -z "$HOME" ] || [ "$HOME" = / ] || [ "$HOME" = "$real" ]; then echo "toddler: refusing to write a Codex login outside a sandbox home" >&2; exit 1; fi',
  'mkdir -p "$HOME/.codex" && tmp=$(mktemp "$HOME/.codex/auth.json.XXXXXX") || exit 1',
  'if cat > "$tmp" && [ -s "$tmp" ] && mv "$tmp" "$HOME/.codex/auth.json"; then exit 0; fi',
  'rm -f "$tmp"; exit 1',
].join("\n")}\n)`;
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
): ProviderAdapter => ({
  label: "Codex",
  // A session that only reads can run here: the planning agent is asked on the first configured provider that states it.
  readOnly: true,
  readOnlyScoring: true,
  readOnlyFlags: {
    bypass: "--dangerously-bypass-approvals-and-sandbox",
    readOnly: "--sandbox read-only",
  },
  // A failed renewal before a stage puts Codex to sleep, since its stage timeout is what the renewal must cover.
  failedRenewalStops: true,
  loginNeedMs: (stageTimeoutMinutes: number) => stageTimeoutMinutes * 60_000,
  timingFeature: 1,
  hosts: ["chatgpt.com", "auth.openai.com"],
  sessionRoot: () => join(homedir(), ".codex/sessions"),
  hostVariables: [
    "CODEX_HOME",
    "OPENAI_API_KEY",
    "CODEX_API_KEY",
    "CODEX_USAGE_COMMAND",
  ],
  // Codex's login has no sleep case of its own: a failed login puts it to sleep with the default reason.
  stopCase: async (): Promise<undefined> => undefined,
  loginWarning: async (): Promise<undefined> => undefined,
  loginLifetime: async (): Promise<undefined> => undefined,
  signInWith(host) {
    if (loginMode() === "server") codexServerSetup();
    else host(this.signIn);
  },
  signInVerb: () => "run ",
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
      setupCommand: codexSetupCommand,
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
    // What to tell the user when the login puts a provider to sleep: server mode signs into the toddler home.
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
  skillLoadLine(names: string[], index?: Map<string, string>): Prompt {
    const paths = skillPaths(names, index);
    return paths.length
      ? prompt("shared-skill-files#codex", {
          skills: names.map((name, i) => `[$${name}](${paths[i]})`).join(" "),
        })
      : joinPrompts([]);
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
