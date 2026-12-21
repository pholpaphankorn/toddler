import assert from "node:assert/strict";
import { request } from "node:http";
import { createServer, connect } from "node:net";
import { after, before, describe, it } from "node:test";
import type { ParentControl } from "../../../src/domain/config/index.ts";
import childProcess, { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer as createHttp } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSandbox } from "@ai-hero/sandcastle";
import { nativeSandbox, sandboxSkip } from "../../native-sandbox.ts";
import {
  allowed,
  confineProfile,
  confineSandboxes,
  isLoopback,
  siteProxyEnv,
  startSiteProxy,
  type ProxyDecision,
  type SiteProxy,
} from "../../../src/infrastructure/sandbox/index.ts";

const rules = (over: Partial<ParentControl>): ParentControl => ({
  internet: "on",
  blockSites: [],
  allowSites: [],
  localhost: true,
  keychain: false,
  from: {},
  ...over,
});

// A CONNECT through the proxy: the status it answers, and what the tunnel carries when it is 200.
const connectThrough = (proxy: SiteProxy, host: string, port: number) =>
  new Promise<{ status: number; body?: string }>((resolve, reject) => {
    const req = request({
      agent: false,
      host: "127.0.0.1",
      port: proxy.port,
      method: "CONNECT",
      path: `${host}:${port}`,
    });
    req.on("connect", (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        return resolve({ status: res.statusCode! });
      }
      socket.once("data", (d) => {
        socket.destroy();
        resolve({ status: 200, body: String(d) });
      });
      socket.write("ping");
    });
    req.on("error", reject);
    req.end();
  });

describe("host site proxy", () => {
  let upstream: ReturnType<typeof createServer>;
  let port: number;
  before(async () => {
    upstream = createServer((s) => s.on("data", (d) => s.write(`echo ${d}`)));
    await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
    port = (upstream.address() as { port: number }).port;
  });
  after(() => upstream.close());

  it("internet on: refuses a blocked host, reaches any other", async () => {
    const proxy = await startSiteProxy(
      () => rules({ blockSites: ["localhost"] }),
      () => ["claude"],
    );
    try {
      assert.equal(
        (await connectThrough(proxy, "localhost", port)).status,
        403,
      );
      assert.deepEqual(await connectThrough(proxy, "127.0.0.1", port), {
        status: 200,
        body: "echo ping",
      });
    } finally {
      await proxy.stop();
    }
  });

  it("internet off: refuses a host off the allow list, reaches one on it", async () => {
    const proxy = await startSiteProxy(
      () => rules({ internet: "off", allowSites: [["127.0.0.1"]] }),
      () => ["codex"],
    );
    try {
      assert.equal(
        (await connectThrough(proxy, "localhost", port)).status,
        403,
      );
      assert.equal(
        (await connectThrough(proxy, "127.0.0.1", port)).status,
        200,
      );
    } finally {
      await proxy.stop();
    }
  });

  it("refuses loopback targets unless localhost is allowed", async () => {
    const proxy = await startSiteProxy(
      () => rules({ localhost: false }),
      () => [],
    );
    try {
      for (const host of [
        "127.0.0.1",
        "localhost",
        "[::1]",
        "[0:0:0:0:0:0:0:1]",
        "[::ffff:7f00:1]",
        "[::ffff:127.0.0.1]",
      ])
        assert.equal((await connectThrough(proxy, host, port)).status, 403);
    } finally {
      await proxy.stop();
    }
    assert.ok(isLoopback("0:0:0:0:0:0:0:1") && isLoopback("::ffff:7f00:1"));
    assert.ok(isLoopback("::ffff:127.0.0.1") && !isLoopback("example.com"));
  });

  // Issue 249's live run reads these to show which hosts each real stage reached and which it was refused.
  it("tells its observer what became of each tunnel", async () => {
    const closed = createServer();
    await new Promise<void>((r) => closed.listen(0, "127.0.0.1", r));
    const closedPort = (closed.address() as { port: number }).port;
    await new Promise<void>((r) => closed.close(() => r()));
    const seen: ProxyDecision[] = [];
    const proxy = await startSiteProxy(
      () => rules({ blockSites: ["localhost"] }),
      () => [],
      (decision) => seen.push(decision),
    );
    try {
      assert.equal(
        (await connectThrough(proxy, "localhost", port)).status,
        403,
      );
      assert.equal(
        (await connectThrough(proxy, "127.0.0.1", port)).status,
        200,
      );
      assert.equal(
        (await connectThrough(proxy, "127.0.0.1", closedPort)).status,
        502,
      );
    } finally {
      await proxy.stop();
    }
    assert.deepEqual(seen, [
      { host: "localhost", port, outcome: "refused" },
      { host: "127.0.0.1", port, outcome: "connected" },
      { host: "127.0.0.1", port: closedPort, outcome: "failed" },
    ]);
  });

  it("forwards plain http after the host check", async () => {
    const web = createHttp((req, res) => res.end(`hello ${req.url}`));
    await new Promise<void>((r) => web.listen(0, "127.0.0.1", r));
    const webPort = (web.address() as { port: number }).port;
    const ask = (proxy: SiteProxy) =>
      new Promise<{ status: number; body: string }>((resolve, reject) => {
        request(
          {
            agent: false,
            host: "127.0.0.1",
            port: proxy.port,
            path: `http://127.0.0.1:${webPort}/x?y=1`,
            headers: { host: `127.0.0.1:${webPort}` },
          },
          (res) => {
            let body = "";
            res.on("data", (d) => (body += d));
            res.on("end", () => resolve({ status: res.statusCode!, body }));
          },
        )
          .on("error", reject)
          .end();
      });
    try {
      for (const [over, status] of [
        [{}, 200],
        [{ blockSites: ["127.0.0.1"] }, 403],
        [{ localhost: false }, 403],
      ] as [Partial<ParentControl>, number][]) {
        const proxy = await startSiteProxy(
          () => rules(over),
          () => [],
        );
        try {
          const got = await ask(proxy);
          assert.equal(got.status, status);
          if (status === 200) assert.equal(got.body, "hello /x?y=1");
        } finally {
          await proxy.stop();
        }
      }
    } finally {
      web.close();
    }
  });

  it("confines Seatbelt profiles to the proxy port while active", () => {
    const original = childProcess.spawn;
    const seen: string[][] = [];
    childProcess.spawn = ((_c: string, args: string[]) => {
      seen.push(args);
      return {} as never;
    }) as never;
    let on = true;
    const undo = confineSandboxes(
      { port: 4321, stop: async () => {} },
      () => on,
    );
    try {
      childProcess.spawn("/usr/bin/sandbox-exec", ["-p", "P", "--", "x"]);
      on = false;
      childProcess.spawn("/usr/bin/sandbox-exec", ["-p", "P", "--", "x"]);
      childProcess.spawn("ls", ["-p", "P"]);
    } finally {
      undo();
    }
    assert.notEqual(childProcess.spawn, original);
    childProcess.spawn = original;
    assert.equal(seen[0]![1], confineProfile("P", 4321));
    assert.match(seen[0]![1]!, /\(deny network\*\)[\s\S]*localhost:4321/);
    assert.equal(seen[1]![1], "P");
    assert.equal(seen[2]![1], "P");
    assert.doesNotMatch(seen[0]![1]!, /network-bind/);
    const open = confineProfile("P", 4321, { loopback: true });
    assert.match(open, /network-bind \(local ip "localhost:\*"\)/);
    assert.match(open, /network-inbound/);
  });

  // Issue 249's live smoke: with the Keychain rule off, Codex 0.174 found no root certificates and failed every TLS handshake.
  it("with the Keychain rule off, points the sandbox at the system roots file", () => {
    const original = childProcess.spawn;
    const envs: (NodeJS.ProcessEnv | undefined)[] = [];
    childProcess.spawn = ((
      _c: string,
      _a: string[],
      options?: { env?: NodeJS.ProcessEnv },
    ) => {
      envs.push(options?.env);
      return {} as never;
    }) as never;
    let keychain = false;
    const undo = confineSandboxes(
      { port: 4321, stop: async () => {} },
      () => true,
      () => ({ keychain }),
    );
    const sandboxEnv = { HOME: "/private/home", HTTPS_PROXY: "proxy" };
    try {
      childProcess.spawn("/usr/bin/sandbox-exec", ["-p", "P", "--", "x"], {
        env: sandboxEnv,
      });
      keychain = true;
      childProcess.spawn("/usr/bin/sandbox-exec", ["-p", "P", "--", "x"], {
        env: sandboxEnv,
      });
    } finally {
      undo();
      childProcess.spawn = original;
    }
    assert.deepEqual(envs[0], {
      HOME: "/private/home",
      HTTPS_PROXY: "proxy",
      SSL_CERT_FILE: "/etc/ssl/cert.pem",
    });
    assert.deepEqual(envs[1], sandboxEnv);
  });

  it("refuses to start Bubblewrap while rules are active (fail closed)", () => {
    const original = childProcess.spawn;
    let started = 0;
    childProcess.spawn = (() => {
      started++;
      return {} as never;
    }) as never;
    let on = true;
    const undo = confineSandboxes({ port: 1, stop: async () => {} }, () => on);
    try {
      assert.throws(() => childProcess.spawn("bwrap", ["--x"]), /Bubblewrap/);
      assert.equal(started, 0);
      on = false;
      childProcess.spawn("bwrap", ["--x"]);
      assert.equal(started, 1);
    } finally {
      undo();
      childProcess.spawn = original;
    }
  });

  it(
    "a real sandbox reaches only the proxy: direct connections and DNS fail",
    {
      skip:
        sandboxSkip ||
        (process.platform !== "darwin" && "Seatbelt confinement only"),
    },
    async () => {
      const root = mkdtempSync(join(tmpdir(), "toddler-proxy-"));
      const proxy = await startSiteProxy(
        () => rules({ blockSites: ["blocked.test"] }),
        () => [],
      );
      const undo = confineSandboxes(proxy, () => true);
      try {
        execFileSync("git", ["init", "-q", "-b", "main", root]);
        execFileSync("git", [
          "-C",
          root,
          "-c",
          "user.name=t",
          "-c",
          "user.email=t@example.invalid",
          "commit",
          "-q",
          "--allow-empty",
          "-m",
          "i",
        ]);
        const sandbox = await createSandbox({
          cwd: root,
          branch: "net",
          sandbox: await nativeSandbox({
            env: { P: String(proxy.port), U: String(port) },
          }),
        });
        try {
          const probe = (code: string) =>
            sandbox.exec(`node -e '${code}'; echo rc=$?`);
          const dial = (p: string) =>
            `require("net").connect(${p},"127.0.0.1").on("connect",()=>process.exit(0)).on("error",()=>process.exit(1))`;
          assert.match((await probe(dial("process.env.P"))).stdout, /rc=0/);
          assert.match((await probe(dial("process.env.U"))).stdout, /rc=1/);
          assert.match(
            (
              await probe(
                'require("dns").lookup("example.com",e=>process.exit(e?1:0))',
              )
            ).stdout,
            /rc=1/,
          );
        } finally {
          await sandbox.close();
        }
      } finally {
        undo();
        await proxy.stop();
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it("refuses plain requests and bad targets", async () => {
    const proxy = await startSiteProxy(
      () => undefined,
      () => [],
    );
    try {
      assert.equal((await connectThrough(proxy, "nonsense", 0)).status, 400);
    } finally {
      await proxy.stop();
    }
  });

  it("stops listening and drops open tunnels", async () => {
    const proxy = await startSiteProxy(
      () => undefined,
      () => [],
    );
    await proxy.stop();
    await new Promise<void>((resolve) => {
      const s = connect(proxy.port, "127.0.0.1");
      s.on("error", (e) => {
        assert.equal((e as NodeJS.ErrnoException).code, "ECONNREFUSED");
        resolve();
      });
      s.on("connect", () => assert.fail("proxy still listening"));
    });
  });

  it("model hosts of the providers pass in both modes", () => {
    const blocked = rules({ blockSites: ["api.anthropic.com", "chatgpt.com"] });
    const off = rules({ internet: "off", allowSites: [["example.com"]] });
    for (const r of [blocked, off]) {
      assert.ok(allowed(r, ["claude"], "api.anthropic.com"));
      assert.ok(allowed(r, ["claude"], "platform.claude.com"));
      assert.ok(allowed(r, ["codex"], "chatgpt.com"));
      assert.ok(allowed(r, ["codex"], "auth.openai.com"));
    }
    assert.ok(!allowed(blocked, ["claude"], "chatgpt.com"));
    assert.ok(!allowed(off, ["claude"], "chatgpt.com"));
  });

  it("matches *. patterns on subdomains and every allow list", () => {
    assert.ok(!allowed(rules({ blockSites: ["*.bad.com"] }), [], "a.bad.com"));
    assert.ok(allowed(rules({ blockSites: ["*.bad.com"] }), [], "bad.com"));
    const off = rules({
      internet: "off",
      allowSites: [["*.a.com", "b.com"], ["b.com"]],
    });
    assert.ok(allowed(off, [], "b.com"));
    assert.ok(!allowed(off, [], "x.a.com"));
    assert.ok(!allowed(rules({ internet: "off" }), [], "b.com"));
  });

  it("env: fetch uses the proxy always; the proxy variables only with one", () => {
    assert.deepEqual(siteProxyEnv(), { NODE_USE_ENV_PROXY: "1" });
    const env = siteProxyEnv({ port: 1234, stop: async () => {} });
    assert.equal(env.NODE_USE_ENV_PROXY, "1");
    assert.equal(env.HTTPS_PROXY, "http://127.0.0.1:1234");
  });
});
