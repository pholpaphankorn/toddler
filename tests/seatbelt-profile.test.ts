// Issue 245: toddler's own Seatbelt rules, checked in a real Seatbelt sandbox on a disposable repository. No Keychain item is read and no model is called.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttps } from "node:https";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { createSandbox } from "@ai-hero/sandcastle";
import type { ParentControl } from "../src/domain/config/index.ts";
import {
  confineProfile,
  confineSandboxes,
  sandcastleProfileVersion,
  siteProxyEnv,
  startSiteProxy,
  type ProfileRules,
} from "../src/infrastructure/sandbox/index.ts";
import { nativeSandbox, sandboxSkip } from "./native-sandbox.ts";

const skip =
  sandboxSkip ||
  (process.platform !== "darwin" && "the Seatbelt profile is macOS only");

const rules = (over: Partial<ParentControl>): ParentControl => ({
  internet: "on",
  blockSites: [],
  allowSites: [],
  localhost: true,
  keychain: false,
  from: {},
  ...over,
});

describe("toddler's Seatbelt profile", () => {
  it("names the Sandcastle release it was built from", () => {
    const installed = JSON.parse(
      readFileSync("node_modules/@ai-hero/sandcastle/package.json", "utf8"),
    ).version;
    assert.equal(sandcastleProfileVersion, installed);
    assert.match(
      confineProfile("P", 1),
      new RegExp(`built on Sandcastle ${installed.replaceAll(".", "\\.")}`),
    );
  });

  it("denies the SecurityServer service unless keychain is on", () => {
    assert.match(
      confineProfile("P", 1),
      /\(deny mach-lookup \(global-name "com\.apple\.SecurityServer"\)\)/,
    );
    assert.match(
      confineProfile("P", 1, { keychain: true }),
      /\(allow mach-lookup \(global-name "com\.apple\.SecurityServer"\)\)/,
    );
  });

  describe("in a real sandbox", { skip }, () => {
    let dir: string;
    let root: string;
    let other: Server;
    let otherPort: number;
    let https: ReturnType<typeof createHttps>;
    let httpsPort: number;
    let sha: string;

    before(async () => {
      dir = mkdtempSync(join(tmpdir(), "toddler-profile-"));
      root = join(dir, "repo");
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
      sha = execFileSync("git", ["-C", root, "rev-parse", "HEAD"])
        .toString()
        .trim();
      // A self-signed certificate for 127.0.0.1, for a TLS server that stands in for a site behind the proxy.
      execFileSync(
        "openssl",
        [
          "req",
          "-x509",
          "-newkey",
          "rsa:2048",
          "-nodes",
          "-days",
          "1",
          "-subj",
          "/CN=127.0.0.1",
          "-addext",
          "subjectAltName=IP:127.0.0.1",
          "-keyout",
          join(dir, "key.pem"),
          "-out",
          join(dir, "cert.pem"),
        ],
        { stdio: "ignore" },
      );
      https = createHttps(
        {
          key: readFileSync(join(dir, "key.pem")),
          cert: readFileSync(join(dir, "cert.pem")),
        },
        (req, res) => {
          // Dumb-HTTP ref advertisement, enough for `git ls-remote`.
          res.end(
            req.url?.includes("info/refs")
              ? `${sha}\trefs/heads/main\n`
              : "tls-ok",
          );
        },
      );
      await new Promise<void>((r) => https.listen(0, "127.0.0.1", r));
      httpsPort = (https.address() as { port: number }).port;
      other = createServer((s) => s.end());
      await new Promise<void>((r) => other.listen(0, "127.0.0.1", r));
      otherPort = (other.address() as { port: number }).port;
    });
    after(() => {
      https.close();
      other.close();
      rmSync(dir, { recursive: true, force: true });
    });

    // Runs `commands` in a fresh sandbox confined with `profile`; returns each command's output with its exit code.
    async function inSandbox(
      parentControl: ParentControl,
      profile: ProfileRules,
      commands: string[],
      extraEnv: (port: number) => Record<string, string> = () => ({}),
    ) {
      const proxy = await startSiteProxy(
        () => parentControl,
        () => [],
      );
      const undo = confineSandboxes(
        proxy,
        () => true,
        () => profile,
      );
      try {
        const sandbox = await createSandbox({
          cwd: root,
          branch: `profile-${Date.now()}`,
          sandbox: await nativeSandbox({
            mounts: [{ hostPath: dir, sandboxPath: dir, readonly: true }],
            env: {
              ...siteProxyEnv(proxy),
              P: String(proxy.port),
              O: String(otherPort),
              S: String(httpsPort),
              CERT: join(dir, "cert.pem"),
              ...extraEnv(proxy.port),
            },
          }),
        });
        try {
          const out: { stdout: string; exitCode: number }[] = [];
          for (const c of commands) out.push(await sandbox.exec(c));
          return out;
        } finally {
          await sandbox.close();
        }
      } finally {
        undo();
        await proxy.stop();
      }
    }

    // bootstrap_look_up on the service: exit 0 when reachable, nonzero when Seatbelt refuses. Reads no keychain data.
    const lookup = `/usr/bin/python3 -c 'import ctypes,sys
l=ctypes.CDLL("/usr/lib/libSystem.B.dylib")
p=ctypes.c_uint32(0)
b=ctypes.c_uint32.in_dll(l,"bootstrap_port")
l.bootstrap_look_up.argtypes=[ctypes.c_uint32,ctypes.c_char_p,ctypes.POINTER(ctypes.c_uint32)]
sys.exit(l.bootstrap_look_up(b,b"com.apple.SecurityServer",ctypes.byref(p)))'`;

    it("keychain off refuses the SecurityServer service; on reaches it", async () => {
      const [off] = await inSandbox(rules({}), { keychain: false }, [lookup]);
      const [on] = await inSandbox(rules({}), { keychain: true }, [lookup]);
      assert.notEqual(off!.exitCode, 0);
      assert.equal(on!.exitCode, 0);
    });

    // Issue 249's live smoke: Codex 0.174 loads root certificates through the SecurityServer service, so with it refused every TLS handshake failed until the sandbox was given the roots as a file.
    it("keychain off still gives TLS clients the system root certificates, as a readable file", async () => {
      const [roots] = await inSandbox(rules({}), { keychain: false }, [
        `/usr/bin/openssl crl2pkcs7 -nocrl -certfile "$SSL_CERT_FILE" | /usr/bin/openssl pkcs7 -print_certs -noout | grep -c '^subject='`,
      ]);
      assert.equal(roots!.exitCode, 0, roots!.stdout);
      assert.ok(Number(roots!.stdout.trim()) > 0, roots!.stdout);
    });

    const dial = (p: string) =>
      `node -e 'require("net").connect(${p},"127.0.0.1").on("connect",()=>process.exit(0)).on("error",()=>process.exit(1))'`;

    it("localhost off dials only the proxy's port; on dials other ports too", async () => {
      const [offProxy, offOther] = await inSandbox(
        rules({ localhost: false }),
        { loopback: false },
        [dial("process.env.P"), dial("process.env.O")],
      );
      assert.equal(offProxy!.exitCode, 0);
      assert.notEqual(offOther!.exitCode, 0);
      const [onProxy, onOther] = await inSandbox(
        rules({}),
        { loopback: true },
        [dial("process.env.P"), dial("process.env.O")],
      );
      assert.equal(onProxy!.exitCode, 0);
      assert.equal(onOther!.exitCode, 0);
    });

    it("curl, git and Node's fetch reach a TLS site through the proxy with the Keychain rule on", async () => {
      const url = "https://127.0.0.1:$S";
      const [curl, git, fetched] = await inSandbox(
        rules({}),
        { loopback: true, keychain: true },
        [
          `/usr/bin/curl -sS --cacert "$CERT" ${url}/x`,
          `GIT_SSL_CAINFO="$CERT" git ls-remote ${url}/r.git`,
          `NODE_EXTRA_CA_CERTS="$CERT" node -e 'fetch("https://127.0.0.1:"+process.env.S+"/x").then(r=>r.text()).then(t=>{console.log(t);process.exit(0)},e=>{console.error(e);process.exit(1)})'`,
        ],
      );
      assert.equal(curl!.stdout, "tls-ok", curl!.stdout);
      assert.match(git!.stdout, new RegExp(`${sha}\\s+refs/heads/main`));
      assert.match(fetched!.stdout, /tls-ok/);
    });
  });
});
