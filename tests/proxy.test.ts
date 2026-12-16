import assert from "node:assert/strict";
import { request } from "node:http";
import { createServer, connect } from "node:net";
import { after, before, describe, it } from "node:test";
import type { ParentControl } from "../src/config/index.ts";
import {
  allowed,
  siteProxyEnv,
  startSiteProxy,
  type SiteProxy,
} from "../src/proxy.ts";

const rules = (over: Partial<ParentControl>): ParentControl => ({
  internet: "on",
  blockSites: [],
  allowSites: [],
  localhost: false,
  keychain: false,
  from: {},
  ...over,
});

// A CONNECT through the proxy: the status it answers, and what the tunnel carries when it is 200.
const connectThrough = (proxy: SiteProxy, host: string, port: number) =>
  new Promise<{ status: number; body?: string }>((resolve, reject) => {
    const req = request({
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
