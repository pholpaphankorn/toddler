// Owns the host proxy that enforces Parent Controls' site rules, the env that points a sandbox at it, and confining a Seatbelt sandbox to its port.
import childProcess from "node:child_process";
import { lookup, type LookupAddress } from "node:dns";
import { createServer, request, type Server } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { BlockList, connect, isIP, type Socket } from "node:net";
import type { ParentControl } from "./config/index.ts";

// Hosts a provider's model calls need; always reachable, whatever the rules say.
export const modelHosts: Record<string, string[]> = {
  claude: ["api.anthropic.com", "platform.claude.com"],
  codex: ["chatgpt.com", "auth.openai.com"],
};

const matches = (pattern: string, host: string) =>
  pattern.startsWith("*.")
    ? host.endsWith(pattern.slice(1).toLowerCase())
    : host === pattern.toLowerCase();

// Whether the rules let a request to `host` through. Model hosts of `providers` always pass.
export function allowed(
  rules: ParentControl | undefined,
  providers: readonly string[],
  host: string,
): boolean {
  host = host.toLowerCase().replace(/\.$/, "");
  if (providers.some((p) => modelHosts[p]?.includes(host))) return true;
  if (!rules) return true;
  if (rules.internet === "off")
    return (
      rules.allowSites.length > 0 &&
      rules.allowSites.every((list) => list.some((p) => matches(p, host)))
    );
  return !rules.blockSites.some((p) => matches(p, host));
}

const loopbackList = new BlockList();
loopbackList.addSubnet("127.0.0.0", 8, "ipv4");
loopbackList.addAddress("0.0.0.0", "ipv4");
loopbackList.addAddress("::1", "ipv6");
loopbackList.addAddress("::", "ipv6");
loopbackList.addSubnet("::ffff:127.0.0.0", 104, "ipv6");

// Whether `host` names this machine, by name or by address in any spelling.
export const isLoopback = (host: string): boolean => {
  host = host
    .toLowerCase()
    .replace(/\.$/, "")
    .replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  const family = isIP(host);
  return (
    family !== 0 && loopbackList.check(host, family === 4 ? "ipv4" : "ipv6")
  );
};

export interface SiteProxy {
  port: number;
  stop(): Promise<void>;
}

// What became of one request: refused by the rules, tunnelled or forwarded to the host, or let through by the rules but not reached.
export interface ProxyDecision {
  host: string;
  port: number;
  outcome: "refused" | "connected" | "failed";
}

// Splits a CONNECT target "host:port" or "[v6]:port".
const target = (text: string) => {
  const m = /^(?:\[([^\]]+)\]|([^:]+)):(\d{1,5})$/.exec(text);
  return m ? { host: m[1] ?? m[2]!, port: Number(m[3]) } : undefined;
};

const blocked =
  "HTTP/1.1 403 Forbidden\r\nX-Toddler-Proxy: blocked by Parent Controls\r\n\r\n";

// Listens on 127.0.0.1 only. Rules are read on every request, so a re-read of the base branch applies at once. The proxy sees host names, never page paths of https, and does not decrypt.
export async function startSiteProxy(
  rules: () => ParentControl | undefined,
  providers: () => readonly string[],
  observe: (decision: ProxyDecision) => void = () => {},
): Promise<SiteProxy> {
  const sockets = new Set<Socket>();
  const loopbackRefused = "loopback refused by Parent Controls";
  const unreached = (error: Error) =>
    error.message === loopbackRefused ? "refused" : "failed";
  // Loopback is refused unless the rules allow localhost; checked on the resolved address too, so a name that points at loopback cannot slip by.
  const loopbackBarred = () => rules()?.localhost === false;
  const guardedLookup = ((
    host: string,
    opts: object,
    cb: (...a: unknown[]) => void,
  ) =>
    lookup(host, opts, (err, address, family) => {
      const list: LookupAddress[] = Array.isArray(address)
        ? address
        : [{ address: address as string, family: family as number }];
      if (!err && loopbackBarred() && list.some((a) => isLoopback(a.address)))
        return cb(new Error(loopbackRefused));
      cb(err, address, family);
    })) as never;
  const refuse = (host: string) =>
    !allowed(rules(), providers(), host) ||
    (loopbackBarred() && isLoopback(host));
  const server: Server = createServer((req, res) => {
    // Plain http arrives with an absolute URL: check the host, then forward.
    let url: URL;
    try {
      url = new URL(req.url ?? "");
    } catch {
      res.writeHead(400).end("toddler proxy: bad request");
      return;
    }
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (url.protocol !== "http:") {
      res.writeHead(400).end("toddler proxy: http only");
      return;
    }
    const port = Number(url.port || 80);
    if (refuse(host)) {
      observe({ host, port, outcome: "refused" });
      res
        .writeHead(403, { "X-Toddler-Proxy": "blocked by Parent Controls" })
        .end("blocked by Parent Controls");
      return;
    }
    const headers = { ...req.headers, host: url.host };
    delete (headers as Record<string, unknown>)["proxy-connection"];
    const out = request(
      {
        host,
        port,
        method: req.method,
        path: url.pathname + url.search,
        headers,
        lookup: guardedLookup,
      },
      (up) => {
        observe({ host, port, outcome: "connected" });
        res.writeHead(up.statusCode ?? 502, up.headers);
        up.pipe(res);
      },
    );
    out.on("error", (error) => {
      if (!res.headersSent) {
        observe({ host, port, outcome: unreached(error) });
        res.writeHead(502);
      }
      res.end();
    });
    req.pipe(out);
  });
  server.on("connection", (s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
    s.on("error", () => {});
  });
  server.on("connect", (req, client: Socket, head) => {
    const to = target(req.url ?? "");
    if (!to || to.port < 1 || to.port > 65535) {
      client.end("HTTP/1.1 400 Bad Request\r\n\r\n");
      return;
    }
    if (refuse(to.host)) {
      observe({ ...to, outcome: "refused" });
      client.end(blocked);
      return;
    }
    let connected = false;
    const upstream = connect(
      { port: to.port, host: to.host, lookup: guardedLookup },
      () => {
        connected = true;
        // The address actually reached, whatever way the target was spelled.
        if (loopbackBarred() && isLoopback(upstream.remoteAddress ?? "")) {
          observe({ ...to, outcome: "refused" });
          client.end(blocked);
          upstream.destroy();
          return;
        }
        observe({ ...to, outcome: "connected" });
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length) upstream.write(head);
        upstream.pipe(client);
        client.pipe(upstream);
      },
    );
    sockets.add(upstream);
    upstream.on("close", () => {
      sockets.delete(upstream);
      client.destroy();
    });
    upstream.on("error", (error) => {
      if (!connected) observe({ ...to, outcome: unreached(error) });
      if (!client.writableEnded && !client.destroyed)
        client.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
    });
    client.on("close", () => upstream.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    port,
    stop: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        for (const s of sockets) s.destroy();
      }),
  };
}

// The env of every sandbox stage. Node's fetch honours the proxy variables only with NODE_USE_ENV_PROXY=1, so it is always set; the proxy variables only when a proxy runs.
export const siteProxyEnv = (proxy?: SiteProxy): Record<string, string> => {
  const env: Record<string, string> = { NODE_USE_ENV_PROXY: "1" };
  if (proxy) {
    const url = `http://127.0.0.1:${proxy.port}`;
    for (const name of [
      "HTTPS_PROXY",
      "https_proxy",
      "HTTP_PROXY",
      "http_proxy",
    ])
      env[name] = url;
    // Localhost must not bypass the proxy's only door; a confined sandbox reaches nothing else.
    env.NO_PROXY = env.no_proxy = "";
  }
  return env;
};

// Sandcastle release whose Seatbelt profile this one is kept in step with by hand; tests fail when the installed release differs, as the cue to re-read its profile.
export const sandcastleProfileVersion = "0.19.0";

export interface ProfileRules {
  // Whether the sandbox may bind, accept and dial on its own loopback, beyond the proxy's port.
  loopback?: boolean;
  // Whether the sandbox may look up the login keychain's Mach service.
  keychain?: boolean;
}

// Seatbelt rules appended to Sandcastle's profile, last match wins: no network but the proxy's loopback port, no DNS service, and the SecurityServer service only with `keychain`.
export const confineProfile = (
  profile: string,
  port: number,
  { loopback = false, keychain = false }: ProfileRules = {},
) =>
  `${profile}
; toddler Parent Controls, built on Sandcastle ${sandcastleProfileVersion}: only the host proxy is reachable, and no DNS.
(deny network*)
(allow network-outbound (remote ip "localhost:${port}"))${
    loopback
      ? `
(allow network-bind (local ip "localhost:*"))
(allow network-inbound (local ip "localhost:*"))
(allow network-outbound (remote ip "localhost:*"))`
      : ""
  }
(deny mach-lookup
  (global-name "com.apple.dnssd.service")
  (global-name "com.apple.mDNSResponder")
  (global-name "com.apple.SystemConfiguration.DNSConfiguration")
  (global-name "com.apple.SystemConfiguration.configd")
  (global-name "com.apple.networkd"))
${
  keychain
    ? '(allow mach-lookup (global-name "com.apple.SecurityServer"))'
    : '(deny mach-lookup (global-name "com.apple.SecurityServer"))'
}
`;

const sandboxExec = "/usr/bin/sandbox-exec";

// The root certificates macOS ships as a PEM file, readable under Sandcastle's profile. Some TLS clients load the system roots through the SecurityServer service, which the Keychain rule denies: Codex 0.174 then finds no roots and fails every handshake with UnknownIssuer, its models refresh reporting "error sending request". SSL_CERT_FILE points those clients at this file instead.
export const systemRootsFile = "/etc/ssl/cert.pem";

// Sandcastle builds its Seatbelt profile with open egress and takes no option to narrow it, so every sandbox-exec this process starts (while `active()` says so) gets the confining rules appended, and with the Keychain rule off its env gets SSL_CERT_FILE. Bubblewrap cannot be confined to the proxy, so while `active()` says so a bwrap start throws: the stage fails closed instead of running with open network and DNS. Returns the undo.
export function confineSandboxes(
  proxy: SiteProxy,
  active: () => boolean,
  rules: () => ProfileRules = () => ({}),
): () => void {
  const original = childProcess.spawn;
  const patched = ((command: string, args?: unknown, ...rest: unknown[]) => {
    if (command === "bwrap" && active())
      throw new Error(
        "Parent Controls site rules cannot be enforced in a Bubblewrap sandbox (Linux/WSL2); refusing to start a stage with open network",
      );
    if (
      command === sandboxExec &&
      Array.isArray(args) &&
      args[0] === "-p" &&
      active()
    ) {
      const profile = rules();
      args = [
        "-p",
        confineProfile(String(args[1]), proxy.port, profile),
        ...args.slice(2),
      ];
      const options = rest[0] as childProcess.SpawnOptions | undefined;
      if (!profile.keychain)
        rest[0] = {
          ...options,
          env: {
            ...(options?.env ?? process.env),
            SSL_CERT_FILE: systemRootsFile,
          },
        };
    }
    return (original as (...a: unknown[]) => unknown)(command, args, ...rest);
  }) as typeof childProcess.spawn;
  childProcess.spawn = patched;
  syncBuiltinESMExports();
  return () => {
    if (childProcess.spawn === patched) childProcess.spawn = original;
    syncBuiltinESMExports();
  };
}
