import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as sandcastle from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { privateHomeAgent } from "../src/sandbox/agent.ts";
import { command } from "../src/process.ts";
import { realClock } from "../src/scheduler.ts";
import { Stage } from "../src/stage/index.ts";
import { codexAdapter } from "../src/providers/codex/index.ts";
import { claudeAdapter } from "../src/providers/claude/index.ts";
import { fixture, issue, report } from "./runner-fixture.ts";

test(
  "Runner keeps a hanging agent's commit and verdict, but rejects silence before a marker",
  { timeout: 120000 },
  async () => {
    for (const mode of ["complete", "normal", "silent", "prose"]) {
      const silent = mode === "silent" || mode === "prose";
      const root = mkdtempSync(join(tmpdir(), "toddler-completion-"));
      const temp = join(root, "temp");
      mkdirSync(temp);
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
      try {
        git("init", "-q", "-b", "main");
        git("config", "user.name", "Test");
        git("config", "user.email", "test@example.invalid");
        writeFileSync(join(root, "base"), "base");
        git("add", "base");
        git("commit", "-qm", "base");
        const base = git("rev-parse", "HEAD");
        const pidfile = join(temp, "child.pid");
        const check = `! kill -0 $(cat '${pidfile}') 2>/dev/null`;
        let checkedHeads = 0;
        const service = join(temp, "service.pid");
        const { runner, state } = fixture(
          {
            install: `sleep 120 >/dev/null 2>&1 & echo $! > '${service}'`,
            verify: `${check} && kill -0 $(cat '${service}')`,
            format: check,
            maxFailedStages: 1,
          },
          root,
        );
        runner.config.roles = {
          implementation: { ...runner.config.roles.implementation, skills: [] },
          review: { ...runner.config.roles.review, skills: [] },
        };
        runner.scheduler.clock = realClock;
        runner.gitCommand = command;
        runner.forge.base = async () => ({ branch: "main", ref: "main" });

        runner.tracker.issues = async () => [issue(1)];
        const adapter = (original: ReturnType<typeof codexAdapter>) => ({
          ...original,
          stopSignal: "SIGTERM" as NodeJS.Signals,
          buildAgent: async () => ({
            setupCommand: "",
            agent: privateHomeAgent({
              name: "script",
              env: {},
              captureSessions: false,
              buildPrintCommand: ({ prompt }: { prompt: string }) => ({
                command: `bash '${join(temp, prompt.includes("sandcastle-review") ? "review.sh" : "implementation.sh")}'`,
              }),
              parseStreamLine: (line: string) => [
                { type: "text" as const, text: line },
              ],
            }),
          }),
        });
        const start = `sleep 120 & child=$!; echo $child > '${pidfile}'\n`;
        writeFileSync(
          join(temp, "implementation.sh"),
          `${mode === "silent" ? "" : "echo work > work; git add work; git commit -qm work\n"}${mode === "normal" ? "" : start}${mode === "silent" ? "echo working" : mode === "prose" ? "echo I will print SANDCASTLE_IMPLEMENTATION_COMPLETE later" : "echo SANDCASTLE_IMPLEMENTATION_COMPLETE"}\n${mode === "normal" ? "" : "wait"}\n`,
        );
        writeFileSync(
          join(temp, "review.sh"),
          `${start}printf '%s\\n' '${report()}'\nwhile :; do echo still-working; sleep 0.05; done\n`,
        );
        const api = {
          ...sandcastle,
          createSandbox: async (
            options: Parameters<typeof sandcastle.createSandbox>[0],
          ) => {
            const home = mkdtempSync(join(temp, "home-"));
            const sandbox = await sandcastle.createSandbox({
              ...options,
              sandbox: noSandbox({ env: { TMPDIR: home, HOME: home } }),
            });
            return {
              ...sandbox,
              run: async (opts: Parameters<typeof sandbox.run>[0]) => {
                const result = await sandbox.run({
                  ...opts,
                  completionTimeoutSeconds: 0.2,
                  // Only silent modes need the idle limit to fire; a loaded machine can pause the others past 0.7s.
                  idleTimeoutSeconds: silent ? 0.7 : 30,
                });
                return result;
              },
            };
          },
        };
        runner.stages = new Stage({
          sandcastle: api,
          sandboxProvider: noSandbox({ env: { TMPDIR: temp, HOME: temp } }),
          config: runner.config,
          root,
          git: async (file, args, options) => {
            if (
              existsSync(pidfile) &&
              args?.[0] === "rev-parse" &&
              args[1] === "HEAD"
            ) {
              await command("sh", ["-c", check]);
              checkedHeads++;
            }
            return command(file, args, options);
          },
          providers: {
            codex: adapter(codexAdapter(async () => "")),
            claude: adapter(
              claudeAdapter(async () => "") as ReturnType<typeof codexAdapter>,
            ),
          },
          clock: realClock,
          completionGraceMs: 200,
        });
        await runner.run("main");
        if (silent) {
          assert.match(
            state.jobs[1].attention?.detail ?? "",
            /Agent idle for 0.7 seconds/,
          );
        } else {
          assert.equal(state.jobs[1].status, "approved");
          assert.equal(state.jobs[1].report?.verdict, "approved");
          if (mode !== "normal") assert.ok(checkedHeads >= 2);
          assert.notEqual(state.jobs[1].implementationSha, base);
          assert.equal(
            git("rev-parse", "toddler/issue-1"),
            state.jobs[1].implementationSha,
          );
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  },
);
