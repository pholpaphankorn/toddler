import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostError } from "../../../src/infrastructure/utils/index.ts";
import {
  blankedTokenEnv,
  sandboxEnv,
  checkFirstAuthor,
  configCredentials,
  serverStartup,
  withForgeCli,
  forgeTokenVariables,
  gitIdentity,
  serverGitCheck,
  withCredentialHelper,
} from "../../../src/adapters/forge/index.ts";
import {
  command,
  type Command,
} from "../../../src/infrastructure/utils/index.ts";

const TOKEN = "ghs_faketoken1234567890";
const tmp = () => mkdtempSync(join(tmpdir(), "gitauth-"));
const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
};

// A smart-HTTP git remote that answers 401 unless the basic-auth password is the token.
async function fakeRemote(bare: string) {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    const auth = req.headers.authorization ?? "";
    const password = Buffer.from(auth.replace(/^Basic /, ""), "base64")
      .toString()
      .split(":")[1];
    if (password !== TOKEN) {
      res.writeHead(401, { "www-authenticate": 'Basic realm="x"' }).end();
      return;
    }
    seen.push(`${req.method} ${req.url}`);
    const [path, query = ""] = (req.url ?? "").split("?");
    const cgi = spawn("git", ["http-backend"], {
      env: {
        ...process.env,
        GIT_PROJECT_ROOT: bare,
        GIT_HTTP_EXPORT_ALL: "1",
        REQUEST_METHOD: req.method,
        PATH_INFO: path,
        QUERY_STRING: query,
        CONTENT_TYPE: req.headers["content-type"] ?? "",
        REMOTE_USER: "x",
        HTTP_CONTENT_ENCODING: req.headers["content-encoding"] ?? "",
      },
    });
    req.pipe(cgi.stdin);
    let head = "";
    let body: Buffer[] = [];
    cgi.stdout.on("data", (d) => body.push(d));
    cgi.on("close", () => {
      const out = Buffer.concat(body);
      const end = out.indexOf("\r\n\r\n");
      head = out.subarray(0, end).toString();
      const headers: Record<string, string> = {};
      let status = 200;
      for (const line of head.split("\r\n")) {
        const [k, ...v] = line.split(": ");
        if (k.toLowerCase() === "status") status = parseInt(v.join(": "));
        else headers[k] = v.join(": ");
      }
      res.writeHead(status, headers).end(out.subarray(end + 4));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}/repo.git`, seen, server };
}

test("a push succeeds with the token only from the credential helper, and leaves it nowhere", async () => {
  const dir = tmp();
  const bare = join(dir, "repo.git");
  git(dir, "init", "-q", "--bare", bare);
  git(bare, "config", "http.receivepack", "true");
  const work = join(dir, "work");
  git(dir, "init", "-q", work);
  git(work, "config", "user.email", "a@b.c");
  git(work, "config", "user.name", "a");
  writeFileSync(join(work, "f"), "x");
  git(work, "add", ".");
  git(work, "commit", "-qm", "one");
  const sha = git(work, "rev-parse", "HEAD").trim();
  const remote = await fakeRemote(dir);
  git(work, "remote", "add", "origin", remote.url);
  const commands: string[] = [];
  const log: string[] = []; // everything toddler would write to its run log
  const spy: Command = async (file, args, options) => {
    commands.push([file, ...(args ?? [])].join(" "));
    try {
      const out = await command(file, args, options);
      log.push(out);
      return out;
    } catch (error) {
      log.push(String((error as Error).message));
      throw error;
    }
  };
  const run = withCredentialHelper(spy, "github", {
    ...process.env,
    GH_TOKEN: TOKEN,
  });
  try {
    const listing = setInterval(() => {
      const ps = spawnSync("ps", ["-axww", "-o", "command"], {
        encoding: "utf8",
      }).stdout;
      assert.ok(!(ps ?? "").includes(TOKEN), "token in process listing");
    }, 20);
    await run("git", ["push", "origin", `${sha}:refs/heads/b`], { cwd: work });
    clearInterval(listing);
    assert.ok(remote.seen.length > 0);
    assert.match(git(bare, "branch", "--list", "b"), /b/);
    assert.ok(!readFileSync(join(work, ".git/config"), "utf8").includes(TOKEN));
    assert.ok(!git(work, "remote", "-v").includes(TOKEN));
    assert.ok(!commands.join("\n").includes(TOKEN));
    assert.ok(!log.join("\n").includes(TOKEN), "token in run log");
    // a failing push must not echo it either
    await run("git", ["push", "origin", "nope:refs/heads/c"], {
      cwd: work,
    }).catch(() => {});
    assert.ok(log.length > 1);
    assert.ok(!log.join("\n").includes(TOKEN), "token in run log");
    // without the helper the remote refuses
    await assert.rejects(
      command("git", ["ls-remote", "origin"], {
        cwd: work,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      }),
    );
  } finally {
    remote.server.close();
  }
});

test("the token variables are blanked for sandboxes", () => {
  for (const name of [
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "GITLAB_TOKEN",
    "GH_TOKEN_FILE",
    "GITLAB_TOKEN_FILE",
    "TODDLER_PUSH_TOKEN",
  ])
    assert.ok(forgeTokenVariables().includes(name), name);
});

const settings = () => {
  const dir = tmp();
  writeFileSync(
    join(dir, "settings.json"),
    JSON.stringify({ gitName: "t", gitEmail: "t@x" }),
  );
  return dir;
};
const okFetch = (login?: string): typeof fetch =>
  (async () =>
    login
      ? new Response(JSON.stringify({ data: { viewer: { login } } }))
      : new Response("no", { status: 403 })) as typeof fetch;

async function repoWith(setup: (root: string, outside: string) => void) {
  const root = tmp();
  const outside = tmp();
  git(root, "init", "-q");
  git(root, "remote", "add", "origin", "https://github.com/o/r.git");
  setup(root, outside);
  return root;
}
const check = (root: string, extra: object = {}) =>
  serverGitCheck({
    root,
    forge: "github",
    env: { GH_TOKEN: TOKEN },
    dir: settings(),
    fetcher: okFetch("my-app[bot]"),
    ...extra,
  });

test("a clean checkout passes", async () => {
  const report = await check(await repoWith(() => {}));
  assert.deepEqual(report.failures, []);
});

test("each persisted credential shape fails, naming where but not the token", async () => {
  const shapes: Record<string, (root: string, outside: string) => void> = {
    header: (root) =>
      git(
        root,
        "config",
        "http.https://github.com/.extraheader",
        `AUTHORIZATION: basic ${TOKEN}`,
      ),
    include: (root, outside) => {
      const file = join(outside, "git-credentials-1.config");
      writeFileSync(
        file,
        `[http "https://github.com/"]\n\textraheader = AUTHORIZATION: basic ${TOKEN}\n`,
      );
      git(root, "config", "include.path", file);
    },
    rewrite: (root) =>
      git(
        root,
        "config",
        `url.https://x:${TOKEN}@github.com/.insteadOf`,
        "https://github.com/",
      ),
    remote: (root) =>
      git(
        root,
        "remote",
        "set-url",
        "origin",
        `https://x:${TOKEN}@github.com/o/r.git`,
      ),
  };
  for (const [name, setup] of Object.entries(shapes)) {
    const root = await repoWith(setup);
    const report = await check(root);
    assert.equal(report.failures.length, 1, name);
    assert.ok(!report.failures[0].includes(TOKEN), name);
    if (name === "include")
      assert.match(report.failures[0], /git-credentials-1\.config/);
    if (name === "remote") assert.match(report.failures[0], /remote origin/);
  }
});

test("github-actions[bot] is refused; an App passes; no answer warns", async () => {
  const root = await repoWith(() => {});
  const bot = await check(root, { fetcher: okFetch("github-actions[bot]") });
  assert.match(bot.failures.join(), /GitHub App token/);
  assert.match(bot.failures.join(), /persist-credentials/);
  assert.deepEqual(
    (await check(root, { fetcher: okFetch("my-app[bot]") })).failures,
    [],
  );
  const none = await check(root, { fetcher: okFetch() });
  assert.deepEqual(none.failures, []);
  assert.equal(none.warnings.length, 1);
  assert.equal(none.identityKnown, false);
});

test("the first pull request's author is checked when identity was unknown", async () => {
  const calls: string[][] = [];
  const gh =
    (author: string): Command =>
    async (_f, args = []) => {
      calls.push(args);
      return args[1] === "view"
        ? JSON.stringify({ author: { login: author } })
        : "https://x/pull/1";
    };
  const bad = checkFirstAuthor(gh("app/github-actions"), "/");
  await assert.rejects(bad("gh", ["pr", "create"]), /GitHub App token/);
  const good = checkFirstAuthor(gh("my-app"), "/");
  assert.equal(await good("gh", ["pr", "create"]), "https://x/pull/1");
});

test("the first author check ends the run: a HostError, and only for a PR this run creates", async () => {
  const gh: Command = async (_f, args = []) =>
    args[1] === "view"
      ? JSON.stringify({ author: { login: "github-actions[bot]" } })
      : args[1] === "list"
        ? JSON.stringify([{ url: "https://x/pull/1", state: "OPEN" }])
        : "https://x/pull/1";
  const guarded = checkFirstAuthor(gh, "/");
  await guarded("gh", ["pr", "list", "--head", "b"]); // an earlier run's PR is not checked
  await assert.rejects(guarded("gh", ["pr", "create"]), HostError);
});

test("a failed first-author lookup is re-checked on the next gh call", async () => {
  let views = 0;
  const gh: Command = async (_f, args = []) => {
    if (args[1] === "view") {
      if (++views === 1) throw new Error("network");
      return JSON.stringify({ author: { login: "github-actions[bot]" } });
    }
    return args[1] === "list" ? "[]" : "https://x/pull/1";
  };
  const guarded = checkFirstAuthor(gh, "/");
  await assert.rejects(guarded("gh", ["pr", "create"]), /network/);
  await assert.rejects(guarded("gh", ["pr", "list"]), HostError);
});

test("the forge CLI child gets a *_FILE token in its own env, and only for its own binary", async () => {
  const file = join(tmp(), "token");
  writeFileSync(file, `${TOKEN}\n`);
  const seen: (string | undefined)[] = [];
  const spy: Command = async (_f, _a, o) => {
    seen.push(o?.env?.GH_TOKEN);
    return "";
  };
  const run = withForgeCli(spy, "github", { GH_TOKEN_FILE: file });
  await run("gh", ["pr", "list"]);
  await run("git", ["status"]);
  assert.equal(seen[0], TOKEN);
  assert.equal(seen[1], undefined);
});

test("a git config failure other than 'no match' is not a clean pass", async () => {
  const boom: Command = async () => {
    throw Object.assign(new Error("boom"), { code: 128 });
  };
  await assert.rejects(configCredentials("/", boom));
});

test("ssh and username-only remotes are not credentials", async () => {
  for (const url of [
    "ssh://git@github.com/o/r.git",
    "https://oauth2@gitlab.com/o/r.git",
  ]) {
    const root = await repoWith((r) =>
      git(r, "remote", "set-url", "origin", url),
    );
    assert.deepEqual((await check(root)).failures, [], url);
  }
});

test("server startup refuses a persisted credential and a github-actions[bot] token", async () => {
  const dirty = await repoWith((r) =>
    git(
      r,
      "config",
      "http.https://github.com/.extraheader",
      `AUTHORIZATION: basic ${TOKEN}`,
    ),
  );
  const o = {
    forge: "github" as const,
    run: command,
    env: { GH_TOKEN: TOKEN },
    dir: settings(),
  };
  await assert.rejects(
    serverStartup({ ...o, root: dirty, fetcher: okFetch("my-app[bot]") }),
    /holds a credential/,
  );
  const clean = await repoWith(() => {});
  await assert.rejects(
    serverStartup({
      ...o,
      root: clean,
      fetcher: okFetch("github-actions[bot]"),
    }),
    /GitHub App token/,
  );
  assert.ok(
    await serverStartup({ ...o, root: clean, fetcher: okFetch("my-app[bot]") }),
  );
});

test("a token also declared in .sandcastle/.env never reaches a sandbox's environment or files", () => {
  const work = tmp();
  // sandcastle imports declared .env keys, then the provider's env overlay wins
  mkdirSync(join(work, ".sandcastle"));
  writeFileSync(
    join(work, ".sandcastle/.env"),
    `GH_TOKEN=${TOKEN}\nGITHUB_TOKEN=${TOKEN}\nTODDLER_PUSH_TOKEN=${TOKEN}\n`,
  );
  const declared: Record<string, string> = {};
  for (const line of readFileSync(join(work, ".sandcastle/.env"), "utf8").split(
    "\n",
  )) {
    const [k, ...v] = line.split("=");
    if (k) declared[k] = v.join("=");
  }
  const merged = {
    ...declared,
    ...sandboxEnv({ name: "bot", email: "b@x" }),
  };
  // bwrap passes every sandbox variable as `--setenv KEY VALUE` on its command line
  const bwrapArgs = Object.entries(merged).flatMap(([k, v]) => [
    "--setenv",
    k,
    v,
  ]);
  assert.ok(
    !bwrapArgs.join(" ").includes(TOKEN),
    "token on bwrap command line",
  );
  // a fake sandbox: a clean process holding exactly that environment
  const r = spawnSync(
    "sh",
    ["-c", "env > out.txt; echo $GH_TOKEN$GITHUB_TOKEN$TODDLER_PUSH_TOKEN"],
    { cwd: work, env: { PATH: process.env.PATH, ...merged }, encoding: "utf8" },
  );
  assert.ok(!r.stdout.includes(TOKEN));
  const seen = readFileSync(join(work, "out.txt"), "utf8");
  assert.ok(!seen.includes(TOKEN));
  // agent commits in a fresh container get an identity
  assert.match(seen, /GIT_AUTHOR_NAME=bot/);
  assert.match(seen, /GIT_COMMITTER_EMAIL=b@x/);
});

test("a pull request listing is never the first-author check", async () => {
  const calls: string[][] = [];
  const gh: Command = async (_f, args = []) => {
    calls.push(args);
    return args[1] === "view"
      ? JSON.stringify({ author: { login: "github-actions[bot]" } })
      : JSON.stringify([{ url: "https://x/pull/9", state: "OPEN" }]);
  };
  const guarded = checkFirstAuthor(gh, "/");
  await guarded("gh", ["pr", "list", "--state", "open"]);
  assert.ok(!calls.some((a) => a[1] === "view"));
  await guarded("gh", ["pr", "list", "--head", "toddler/x"]);
  assert.ok(!calls.some((a) => a[1] === "view"));
});

test("commit identity comes from settings or the App, else doctor fails naming the settings", async () => {
  assert.deepEqual(gitIdentity({}, settings()), { name: "t", email: "t@x" });
  const app = tmp();
  writeFileSync(
    join(app, "settings.json"),
    JSON.stringify({ githubApp: { slug: "bot", id: 7 } }),
  );
  assert.equal(gitIdentity({}, app)?.name, "bot[bot]");
  const empty = tmp();
  assert.equal(gitIdentity({}, empty), undefined);
  const report = await check(await repoWith(() => {}), { dir: empty });
  assert.match(report.failures.join(), /gitName and gitEmail.*settings\.json/);
});
