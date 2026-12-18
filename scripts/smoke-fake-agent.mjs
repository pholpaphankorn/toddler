// The fake `claude`, `codex`, usage command and verify command for `npm run smoke:overnight`.
// Installed by scripts/smoke-overnight.ts into a temp bin/ next to config.json and fixtures/.
// Usage: node smoke-fake-agent.mjs <claude|codex|usage|verify> [provider] [args...]
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(readFileSync(join(here, "config.json"), "utf8"));
const [kind, ...args] = process.argv.slice(2);

// The sandbox cannot write outside its own dirs, so first-call state and events live in the smoke script's server.
const ask = async (path) => {
  const response = await fetch(`http://127.0.0.1:${config.port}${path}`);
  return response.text();
};
const first = async (key) =>
  (await ask(`/first?key=${encodeURIComponent(key)}`)) === "1";
const event = (name) => ask(`/event?name=${encodeURIComponent(name)}`);
const fixture = (name) => readFileSync(join(here, "fixtures", name), "utf8");
const readStdin = () => {
  try {
    return readFileSync(0, "utf8");
  } catch {
    return "";
  }
};

if (kind === "usage") {
  const window = { remainingPercent: 90, resetsAt: null };
  console.log(
    JSON.stringify({
      observedAt: Date.now(),
      allowed: null,
      fiveHour: window,
      weekly: window,
      weeklyByModel: {},
    }),
  );
} else if (kind === "verify") {
  // The first verify hangs, to prove it is killed; later ones pass.
  const hang = await first("verify");
  await event(`verify ${hang ? `hang ${process.pid}` : "pass"}`);
  if (hang) setInterval(() => {}, 1000);
} else if (args[0] === "--version") {
  console.log(`smoke-fake-${kind} 0.0.0`);
} else if (
  (kind === "claude" && args[0] === "auth" && args[1] === "status") ||
  (kind === "codex" && args[0] === "login" && args[1] === "status")
) {
  // A host `claude` call renews the login: move the stored expiry later.
  const file = process.env.CLAUDE_CONFIG_DIR
    ? join(process.env.CLAUDE_CONFIG_DIR, ".credentials.json")
    : "";
  if (kind === "claude" && file && existsSync(file)) {
    const stored = JSON.parse(readFileSync(file, "utf8"));
    stored.claudeAiOauth.expiresAt = Date.now() + 8 * 3600_000;
    writeFileSync(file, JSON.stringify(stored));
  }
  console.log("signed in");
} else if (kind === "codex" && args[0] === "app-server") {
  // Just enough JSON-RPC for the host renewal call.
  let buffer = "";
  process.stdin.on("data", (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      try {
        const message = JSON.parse(line);
        if (message.id !== undefined)
          console.log(JSON.stringify({ id: message.id, result: {} }));
      } catch {}
    }
  });
} else if (
  kind === "codex" &&
  args[args.indexOf("--sandbox") + 1] === "read-only"
) {
  // toddler's read-only calls (issue scoring, planning) are not agent runs: their prompts carry every issue's marker,
  // so treating them as runs would use up the one misbehaviour each issue's implementation must meet. The answer
  // holds no score or plan, so toddler goes on with its own estimate and queue order.
  await event(`read-only ${kind}`);
  process.stdout.write(fixture("codex-read-only.jsonl"));
} else {
  await runAgent(kind, readStdin());
}

async function runAgent(provider, prompt) {
  const role = prompt.includes("Do not edit files or commit.")
    ? "review"
    : "implementation";
  const marker = /MARKER: ([a-z0-9-]+)/.exec(prompt)?.[1] ?? "do-work";
  const issue = /SMOKE-ISSUE-(\d+)/.exec(prompt)?.[1] ?? "0";
  await event(`agent ${provider} ${role} ${issue} ${marker}`);
  if (role === "review") {
    process.stdout.write(fixture(`${provider}-review.jsonl`));
    return;
  }
  // A misbehaving agent misbehaves only on its first call.
  if (marker !== "do-work" && (await first(`${issue}:${marker}`))) {
    await event(`misbehave ${provider} ${issue} ${marker}`);
    if (marker === "exit-1") {
      console.error("smoke: the fake agent crashed");
      process.exit(1);
    }
    if (marker === "limit-line" || marker === "login-401") {
      const resets =
        provider === "claude"
          ? String(Math.floor(Date.now() / 1000) + 20)
          : new Date(Date.now() + 90_000).toLocaleString("en-US", {
              month: "short",
              day: "numeric",
              year: "numeric",
              hour: "numeric",
              minute: "2-digit",
            });
      const stream = fixture(
        `${provider}-${marker === "limit-line" ? "limit" : "login"}.jsonl`,
      ).replaceAll("__RESETS_AT__", resets);
      process.stdout.write(stream);
      process.exit(1);
    }
    if (marker === "forget-commit") {
      writeFileSync(`smoke-${issue}.txt`, `issue ${issue}\n`);
      process.stdout.write(fixture(`${provider}-implement.jsonl`));
      return;
    }
  }
  // Long enough for the script to signal a run that has an agent running.
  await new Promise((resolve) => setTimeout(resolve, 3000));
  writeFileSync(`smoke-${issue}.txt`, `issue ${issue}\n`);
  const git = (...gitArgs) =>
    spawnSync(
      "git",
      [
        "-c",
        "user.name=Smoke",
        "-c",
        "user.email=smoke@example.invalid",
        ...gitArgs,
      ],
      { stdio: "inherit" },
    );
  git("add", "-A");
  git("commit", "-q", "-m", `Smoke: issue ${issue}`);
  process.stdout.write(fixture(`${provider}-implement.jsonl`));
}
