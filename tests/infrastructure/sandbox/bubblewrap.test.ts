import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash, randomBytes } from "node:crypto";
import * as sandcastle from "@ai-hero/sandcastle";
import "../../../src/domain/quota/index.ts"; // loads before the providers it cycles with
import { bubblewrapSkip as skip } from "../../bubblewrap.ts";
import { sandboxProvider } from "../../../src/infrastructure/sandbox/index.ts";
import { sweepSandbox } from "../../../src/infrastructure/sandbox/sweep.ts";
import { claudeAdapter } from "../../../src/adapters/providers/claude/index.ts";

const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    "git",
    [
      "-C",
      cwd,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.invalid",
      ...args,
    ],
    { encoding: "utf8" },
  );

// A repo whose .sandcastle/.env declares each key in `declared`.
function repoWith(declared: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), "toddler-bwrap-"));
  const repo = join(root, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  mkdirSync(join(repo, ".sandcastle"));
  writeFileSync(
    join(repo, ".sandcastle/.env"),
    Object.entries(declared)
      .map(([k, v]) => `${k}=${v}\n`)
      .join(""),
  );
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "f");
  return { root, repo };
}

// The count of host processes whose command line holds `needle`; prints nothing.
const listed = (needle: string) =>
  execFileSync("ps", ["-axww", "-o", "args="], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\n")
    .filter((line) => line.includes(needle)).length;

async function inSandbox<T>(
  repo: string,
  action: (sandbox: sandcastle.Sandbox) => Promise<T>,
  options: { path?: string } = {},
): Promise<T> {
  const hostPath = process.env.PATH;
  // The sandbox reads the host PATH, and binds its directories, when it is created.
  if (options.path !== undefined) process.env.PATH = options.path;
  let sandbox: sandcastle.Sandbox;
  try {
    sandbox = await sandcastle.createSandbox({
      cwd: repo,
      branch: "bwrap",
      sandbox: await sandboxProvider(),
    });
  } finally {
    if (options.path !== undefined) process.env.PATH = hostPath;
  }
  try {
    return await action(sandbox);
  } finally {
    await sandbox.close();
  }
}

test(
  "a Linux stage has its own home, /tmp and process namespace",
  { timeout: 60_000, skip },
  async () => {
    const { root, repo } = repoWith();
    const marker = `toddler-host-${randomBytes(6).toString("hex")}`;
    writeFileSync(join(tmpdir(), marker), "");
    // Sandcastle binds each PATH directory read-only at its host path, so a
    // PATH entry under /home, such as CI's ~/.local/bin, would put that home in
    // the sandbox's /home. Without one, /home holds only the sandbox's own.
    const path = process.env
      .PATH!.split(":")
      .filter((dir) => !dir.startsWith("/home/"))
      .join(":");
    try {
      await inSandbox(
        repo,
        async (sandbox) => {
          const run = (c: string) =>
            sandbox.exec(c).then((r) => r.stdout.trim());
          assert.equal(await run("echo $HOME"), "/home/agent");
          assert.equal(await run("echo $TMPDIR"), "/tmp");
          assert.equal(await run(`ls /tmp | grep -c ${marker} || true`), "0");
          assert.equal(
            await run(
              `test -e /proc/${process.pid} && echo seen || echo hidden`,
            ),
            "hidden",
          );
          assert.equal(await run("ls /home"), "agent");
        },
        { path },
      );
    } finally {
      rmSync(join(tmpdir(), marker), { force: true });
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test(
  "a secret declared in .sandcastle/.env reaches the agent but no bwrap command line or process listing",
  { timeout: 60_000, skip },
  async () => {
    const token = `sk-ant-oat01-${randomBytes(48).toString("base64url")}`;
    const { root, repo } = repoWith({ CLAUDE_CODE_OAUTH_TOKEN: token });
    try {
      await inSandbox(repo, async (sandbox) => {
        let reported!: (digest: string) => void;
        const digest = new Promise<string>((resolve) => {
          reported = resolve;
        });
        // The command reports a digest, since the token typed into it would be
        // on its own command line, and runs until the listing has been taken.
        const running = sandbox.exec(
          'printf "TOKEN %s\\n" "$(printf %s "$CLAUDE_CODE_OAUTH_TOKEN" | sha256sum | cut -d" " -f1)"; ' +
            "while [ ! -e .listed ]; do sleep 0.1; done",
          {
            onLine: (line) => {
              const match = /^TOKEN ([0-9a-f]{64})$/.exec(line.trim());
              if (match) reported(match[1]);
            },
          },
        );
        const given = await Promise.race([
          digest,
          running.then(() => undefined),
        ]);
        const shown = listed(token);
        writeFileSync(join(sandbox.worktreePath, ".listed"), "");
        await running;
        assert.equal(
          given,
          createHash("sha256").update(token).digest("hex"),
          "the agent's CLAUDE_CODE_OAUTH_TOKEN is not the declared one",
        );
        assert.equal(shown, 0, "the process listing shows the token");
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test(
  "a token reaches the sandbox only as setup stdin into a 0600 file",
  { timeout: 60_000, skip },
  async () => {
    const token = `sk-ant-oat01-${randomBytes(48).toString("base64url")}`;
    const { root, repo } = repoWith();
    try {
      await inSandbox(repo, async (sandbox) => {
        // Before the setup command reads its stdin, nothing holds the token.
        const before = await sandbox.exec(
          "env; git remote -v; cat .git/config 2>/dev/null; true",
        );
        assert.ok(!before.stdout.includes(token));
        // toddler's own Claude setup, run the way stage.ts runs it.
        const built = await claudeAdapter(async () => token).buildAgent({
          sandcastle,
          model: "claude-fake",
        });
        assert.ok(!built.setupCommand.includes(token));
        const setup = await sandbox.exec(`umask 077; ${built.setupCommand}`, {
          stdin: built.setupStdin,
        });
        assert.equal(setup.exitCode, 0);
        const files = await sandbox.exec(
          'stat -c "%a %n" "$HOME"/.toddler-claude-token',
        );
        assert.match(files.stdout.trim(), /^600 /);
        const after = await sandbox.exec(
          "env; git remote -v; cat .git/config; true",
        );
        assert.ok(!after.stdout.includes(token));
        const file = await sandbox.exec('cat "$HOME/.toddler-claude-token"');
        assert.equal(file.stdout, token);
      });
      assert.equal(
        git(repo, "config", "--list").includes(token) ||
          git(repo, "remote", "-v").includes(token),
        false,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test(
  "the agent sweep kills a leftover whose cwd is the sandbox's private /tmp",
  { timeout: 60_000, skip },
  async () => {
    const { root, repo } = repoWith();
    const sleeper = `30${Math.floor(Math.random() * 90000) + 10000}`;
    try {
      await inSandbox(repo, async (sandbox) => {
        const running = sandbox
          .exec(`cd /tmp && exec sleep ${sleeper}`)
          .catch(() => undefined);
        let pid = 0;
        for (let i = 0; i < 50 && !pid; i++) {
          await new Promise((r) => setTimeout(r, 100));
          const found = spawnSync("pgrep", ["-f", `^sleep ${sleeper}$`], {
            encoding: "utf8",
          }).stdout.trim();
          pid = Number(found.split("\n")[0]) || 0;
        }
        assert.ok(pid, "the leftover never started");
        const killed = await sweepSandbox(sandbox, 1);
        assert.ok(killed.includes(pid), "the sweep missed the /tmp leftover");
        await running;
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test(
  "toddler run exits non-zero before any stage and names the fix when Bubblewrap cannot start",
  { skip: process.platform !== "linux" && "Bubblewrap runs only on Linux" },
  () => {
    const root = mkdtempSync(join(tmpdir(), "toddler-run-bwrap-"));
    try {
      const bin = join(root, "bin");
      mkdirSync(bin);
      writeFileSync(
        join(bin, "bwrap"),
        "#!/bin/sh\necho 'bwrap: No permissions to create new namespace' >&2\nexit 1\n",
      );
      chmodSync(join(bin, "bwrap"), 0o755);
      const repo = join(root, "repo");
      execFileSync("git", ["init", "-q", "-b", "main", repo]);
      const main = fileURLToPath(
        new URL("../../../src/main.ts", import.meta.url),
      );
      const env = {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        GIT_AUTHOR_NAME: "t",
        GIT_AUTHOR_EMAIL: "t@example.com",
        GIT_COMMITTER_NAME: "t",
        GIT_COMMITTER_EMAIL: "t@example.com",
      };
      const run = (mode: string) =>
        spawnSync(process.execPath, [main, mode], {
          cwd: repo,
          env,
          encoding: "utf8",
        });
      assert.equal(run("init").status, 0);
      const result = run("run");
      assert.notEqual(result.status, 0);
      assert.match(result.stderr + result.stdout, /sudo apparmor_parser/);
      assert.ok(!existsSync(join(repo, ".sandcastle/worktrees")));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
