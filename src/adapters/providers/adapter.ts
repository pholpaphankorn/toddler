// Owns the ProviderAdapter interface every provider implements and the LimitSignal type it reports; leaves each provider's calls and parsing to its own folder.
import type { Prompt, Reading } from "../../infrastructure/utils/index.ts";
import type { Defaults } from "../../domain/config/index.ts";
import type { AgentRequest, BuiltAgent, StreamLimit } from "./shared.ts";

export interface LimitSignal {
  type?: string;
  resetsAt?: number;
}

// Why a provider's login put it to sleep, and whether a sign-in is the fix.
export interface LoginStop {
  why: string;
  signIn: boolean;
}

// How `toddler setup` and the stop notes name a provider's sign-in.
export interface SignInEntry {
  command: string;
  status: string[];
  login: string[];
  // The command a stop note names; undefined when the provider's sign-in is the operator's setup.
  stopCommand: () => string | undefined;
}

// The facts and calls the rest of toddler asks of one provider. Adding a provider means writing one adapter that satisfies this interface and registering it in the providers table.
export interface ProviderAdapter {
  // The name the Claude and Codex wording uses in messages ("Claude", "Codex").
  label: string;
  // Whether the provider can run a session that only reads (the planning agent).
  readOnly: boolean;
  // Whether the provider's read-only scoring session may run.
  readOnlyScoring: boolean;
  // The flags a read-only scoring session swaps in for the provider's bypass flag.
  readOnlyFlags: { bypass: string; readOnly: string };
  // Whether a failed login renewal before a stage puts the provider to sleep (false: the stage starts anyway).
  failedRenewalStops: boolean;
  // Under this many milliseconds of login left, the login is renewed before a stage.
  loginNeedMs(stageTimeoutMinutes: number): number;
  // The one feature the timing model takes from the provider.
  timingFeature: number;
  // Hosts the provider's model calls need; the proxy always allows them.
  hosts: string[];
  // Where the provider's own session files live.
  sessionRoot(): string;
  // Variables that hold the provider's host-only settings and keys; blanked in every sandbox.
  hostVariables: string[];
  // The signal that stops the provider's shell commands.
  stopSignal: NodeJS.Signals;
  // Whether the provider reports its quota on the stream.
  streamQuota: boolean;
  streamLimit(line: string): StreamLimit | undefined;

  login(): Promise<string>;
  checkLogin(): Promise<void>;
  loginLeft(): Promise<number | undefined>;
  renewLogin(minLeftMs?: number): Promise<boolean>;
  // The stop reason for a login that failed, from the stored login; undefined when the provider has none.
  stopCase(): Promise<LoginStop | undefined>;
  // A doctor-style warning about the login's remaining life, when there is one.
  loginWarning(): Promise<string | undefined>;
  // A doctor line on how long the login lasts, starting "WARN" or "OK  ".
  loginLifetime(): Promise<string | undefined>;
  signIn: SignInEntry;
  // Runs `toddler setup`'s sign-in: `host` runs the sign-in command in host mode; a provider with its own server-mode setup does that instead.
  signInWith(host: (entry: SignInEntry) => void): void;
  // The word before a stop note's sign-in command: "run " or "" when the note already says what to do.
  signInVerb(): string;

  // `renewed` is set only by the read itself, once, after a login renewal.
  readUsage(config: Defaults, renewed?: boolean): Promise<Reading>;
  version(): Promise<string>;
  buildAgent(request: AgentRequest): Promise<BuiltAgent>;

  modelMatches(label: string, model: string): boolean;
  limitSignal(line: string, now?: number): LimitSignal | undefined;
  limitModel(type: string | undefined, model: string): string | undefined;
  loginSignal(line: string): boolean;
  skillLoadLine(names: string[], index?: Map<string, string>): Prompt;
  doctorChecks(models: string[]): [string, () => Promise<string>][];
  doctorNotes(models: string[]): string[];
}
