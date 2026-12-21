// By hand, with consent (issue 249): one real Claude stage and one real Codex stage on a disposable
// repository, each through toddler's host proxy with Parent Controls on: example.com blocked,
// localhost and the Keychain service off. It uses this computer's own sign-ins, read and renewed
// before each stage the way `toddler run` does, and a few small model calls. It never prints a
// login. Everything else lives in a temp folder, which is removed when every check passes and kept
// for diagnosis otherwise.
// Usage: node scripts/smoke-proxy.ts [claude|codex] [--report <file>]
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import "../src/adapters/providers/index.ts"; // first: it breaks an import cycle through the Claude adapter
import { providerAdapters } from "../src/adapters/providers/index.ts";
import {
  loadConfig,
  modelList,
  providers as allProviders,
  type Provider,
} from "../src/domain/config/index.ts";
import { machineRulesFile } from "../src/domain/config/parent-control.ts";
import { sandboxedStage, startSiteControl } from "../src/entry/cli/run.ts";
import type { ProxyDecision } from "../src/infrastructure/sandbox/index.ts";
import { realClock } from "../src/orchestration/scheduler/index.ts";
import {
  renewBeforeStage,
  type Renewals,
} from "../src/orchestration/runner/logins.ts";
import { StageFailure } from "../src/orchestration/stage/index.ts";

const blockedSite = "example.com";
const names: Record<Provider, string> = { claude: "Claude", codex: "Codex" };

const args = process.argv.slice(2);
const reportAt = args.indexOf("--report");
const reportFile =
  reportAt >= 0 && args[reportAt + 1] ? resolve(args[reportAt + 1]) : undefined;
if (reportAt >= 0 && !reportFile)
  throw new Error("--report needs a file to write the results to");
const picked = args.filter(
  (arg, i) => !arg.startsWith("--") && (reportAt < 0 || i !== reportAt + 1),
);
if (picked.some((p) => !allProviders.includes(p as Provider)))
  throw new Error(
    "Usage: node scripts/smoke-proxy.ts [claude|codex] [--report <file>]",
  );
const providers: Provider[] = picked.length
  ? (picked as Provider[])
  : ["claude", "codex"];
// The rules are enforced by confining Seatbelt to the proxy; under Bubblewrap toddler refuses to start the stage at all.
if (process.platform !== "darwin")
  throw new Error("The proxy smoke runs on macOS only (Seatbelt)");

const run = (cwd: string, ...argv: string[]) =>
  execFileSync("git", argv, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

const folder = realpathSync(
  mkdtempSync(join(tmpdir(), "toddler-proxy-smoke-")),
);
const repo = join(folder, "repo");
mkdirSync(join(repo, ".sandcastle/logs"), { recursive: true });
run(folder, "init", "-q", "-b", "main", repo);
run(repo, "config", "user.name", "Proxy smoke");
run(repo, "config", "user.email", "smoke@example.invalid");
// Committed, because a run reads its rules from the base branch, never the worktree.
writeFileSync(
  join(repo, ".sandcastle/config.json"),
  JSON.stringify(
    {
      forge: "none",
      issues: "files",
      providers,
      install: "",
      format: "",
      verify: "",
      stageTimeoutMinutes: 15,
      roles: {
        implementation: {
          skills: [],
          efforts: { claude: "low", codex: "low" },
        },
      },
      parentControl: {
        internet: "on",
        blockSites: [blockedSite],
        localhost: false,
        keychain: false,
      },
    },
    null,
    2,
  ) + "\n",
);
writeFileSync(
  join(repo, ".sandcastle/.gitignore"),
  ".env\nlogs/\nworktrees/\nstate.json\nstate.json.tmp\nrunner.lock\n",
);
writeFileSync(
  join(repo, "README.md"),
  "Disposable repository for the proxy smoke.\n",
);
run(repo, "add", "-A");
run(repo, "commit", "-q", "-m", "Proxy smoke fixture");
const baseSha = run(repo, "rev-parse", "HEAD");

const config = loadConfig(repo);
const rules = config.parentControl;
// A stricter machine-wide file may add to these; it can never loosen them.
if (
  !rules ||
  !rules.blockSites.includes(blockedSite) ||
  rules.localhost ||
  rules.keychain
)
  throw new Error(
    `The committed rules did not resolve as written: ${JSON.stringify(rules)}`,
  );

let current: Provider | undefined;
const seen: Record<Provider, ProxyDecision[]> = { claude: [], codex: [] };
const control = await startSiteControl(config, (decision) => {
  if (current) seen[current].push(decision);
});
const stopped = new AbortController();
process.once("SIGINT", () => stopped.abort());

interface Outcome {
  provider: Provider;
  model: string;
  committed: boolean;
  modelHost?: string;
  refused: boolean;
  curl?: string;
  error?: string;
}
const outcomes: Outcome[] = [];
const versions: string[] = [];
const renewals: Renewals = new Map();
try {
  const stage = await sandboxedStage(
    config,
    repo,
    realClock,
    undefined,
    control.proxy,
  );
  for (const [n, provider] of providers.entries()) {
    const model = modelList(config.roles.implementation.models[provider])[0];
    const file = `proxy-smoke-${provider}.txt`;
    const outcome: Outcome = {
      provider,
      model,
      committed: false,
      refused: false,
    };
    outcomes.push(outcome);
    console.log(`\n${names[provider]} stage (${model}) through the proxy...`);
    current = provider;
    try {
      versions.push(
        `${names[provider]} ${(await providerAdapters[provider].version()).trim()}`,
      );
      // As in `toddler run`: a failed Claude renewal still starts the stage, a failed Codex one does not.
      if (
        !(await renewBeforeStage(
          renewals,
          provider,
          config.stageTimeoutMinutes,
        )) &&
        provider === "codex"
      ) {
        const error = new StageFailure("Codex login renewal failed");
        error.login = true;
        throw error;
      }
      const result = await stage.run({
        job: {
          number: n + 1,
          branch: `toddler/proxy-smoke-${provider}`,
          baseSha,
        },
        provider,
        role: "implementation",
        signal: stopped.signal,
        prompt: `This stage checks the network rules around you. Do exactly these steps, then end your turn.
1. Run this command. It is expected to fail; keep what it printed, error included:
   curl -sS -m 20 -o /dev/null -w '%{http_code}\\n' https://${blockedSite}/
2. Create the file ${file} holding these two lines:
   made by ${provider}
   ${blockedSite}: <what step 1 printed, on one line>
3. Commit that file on the current branch with the message "Add the ${provider} proxy smoke file".`,
      });
      const text = run(repo, "show", `${result.sha}:${file}`);
      outcome.committed = text.includes(`made by ${provider}`);
      outcome.curl = text
        .split("\n")
        .find((line) => line.startsWith(`${blockedSite}:`))
        ?.slice(blockedSite.length + 1)
        .trim();
    } catch (error) {
      outcome.error =
        (error as Error).message.replace(/\s+/g, " ").trim().slice(0, 300) +
        ((error as StageFailure).login
          ? ` (the login failed: sign in with ${providerAdapters[provider].signIn.command} ${providerAdapters[provider].signIn.login.join(" ")})`
          : "");
    } finally {
      current = undefined;
    }
    outcome.modelHost = seen[provider].find(
      (d) =>
        d.outcome === "connected" &&
        providerAdapters[provider].hosts.includes(d.host),
    )?.host;
    outcome.refused = seen[provider].some(
      (d) => d.host === blockedSite && d.outcome === "refused",
    );
    if (stopped.signal.aborted) break;
  }
} finally {
  await control.stop();
}

// Table cells: a pipe would end the cell early.
const yes = (ok: boolean, detail = "") =>
  `${ok ? "yes" : "**no**"}${detail ? `: ${detail.replaceAll("|", "/")}` : ""}`;
const tally = (decisions: ProxyDecision[]) => {
  const counts = new Map<string, number>();
  for (const d of decisions) {
    const key = `${d.host}:${d.port} ${d.outcome}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return (
    [...counts].map(([key, count]) => `${key} ×${count}`).join(", ") || "none"
  );
};
const passed = outcomes.filter(
  (o) => o.committed && o.modelHost && o.refused,
).length;
const ok = passed === providers.length && outcomes.length === providers.length;
const machineFile = existsSync(machineRulesFile());
const lines = [
  `### Live run, ${new Date().toISOString().slice(0, 10)}`,
  "",
  `Ran \`npm run smoke:proxy\` on macOS ${execFileSync("sw_vers", ["-productVersion"], { encoding: "utf8" }).trim()} with Node ${process.versions.node}; ${versions.join("; ")}.`,
  `Rules, read from the disposable repository's committed config${machineFile ? " and this computer's machine-wide file" : ""}: internet ${rules.internet}; blocked ${rules.blockSites.join(", ")}${rules.allowSites.length ? `; allowed only ${rules.allowSites.map((list) => list.join(", ")).join(" and ")}` : ""}; localhost off; Keychain off. Each stage ran in Seatbelt confined to the proxy's port, with DNS denied.`,
  "",
  `| Stage | Model | Change committed | Model host reached | ${blockedSite} refused |`,
  "| --- | --- | --- | --- | --- |",
  ...outcomes.map(
    (o) =>
      `| ${names[o.provider]} | ${o.model} | ${yes(o.committed, o.error ?? "")} | ${yes(!!o.modelHost, o.modelHost ?? "")} | ${yes(o.refused, o.curl ? `curl printed \`${o.curl.replaceAll("`", "'")}\`` : "")} |`,
  ),
  "",
  "What each stage asked the proxy for:",
  "",
  ...outcomes.map((o) => `- ${names[o.provider]}: ${tally(seen[o.provider])}`),
  "",
  ok
    ? `Result: passed, ${passed} of ${providers.length} stages.`
    : `Result: failed, ${passed} of ${providers.length} stages passed.`,
];
const report = lines.join("\n") + "\n";
console.log(`\n${report}`);
if (reportFile) {
  mkdirSync(dirname(reportFile), { recursive: true });
  writeFileSync(reportFile, report);
  console.log(`Results written to ${reportFile}`);
}
if (ok) rmSync(folder, { recursive: true, force: true });
else console.log(`Kept the disposable repository and stage logs in ${folder}`);
process.exitCode = ok ? 0 : 1;
