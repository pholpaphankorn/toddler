// Owns the Codex app-server JSON-RPC client for account queries; leaves login files and usage parsing to other files.
import { subscriptionEnv } from "../../../infrastructure/utils/index.ts";
import { spawn } from "node:child_process";
import { codexHome } from "./login.ts";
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
