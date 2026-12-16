// Owns running commands, the command type and the subscription environment. Leaves what the commands are for to other files.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const exec = promisify(execFile);

export interface CommandOptions {
  cwd?: string;
  timeout?: number;
  raw?: boolean;
  env?: NodeJS.ProcessEnv;
}
export type Command = (
  file: string,
  args?: string[],
  options?: CommandOptions,
) => Promise<string>;

export const command: Command = async (file, args = [], options = {}) => {
  const { raw, ...execOptions } = options;
  const { stdout } = await exec(file, args, {
    encoding: "utf8",
    timeout: 30_000,
    maxBuffer: 8 * 1024 * 1024,
    ...execOptions,
  });
  return raw ? stdout : stdout.trim();
};
// Only user-owned adapter commands; never pass issue content to a host shell.
export function adapter(text: string, timeoutMs: number): Promise<string> {
  return command("/bin/sh", ["-c", text], { timeout: timeoutMs });
}
export function subscriptionEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of ["OPENAI_API_KEY", "CODEX_API_KEY", "ANTHROPIC_API_KEY"])
    delete env[key];
  return env;
}
