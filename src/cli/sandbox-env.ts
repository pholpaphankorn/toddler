import { blankedSandboxEnv } from "../sandbox/index.ts";
import { siteProxyEnv, type SiteProxy } from "../proxy.ts";
import { gitIdentity, sandboxEnv } from "../gitauth.ts";
import { loginMode } from "../machine.ts";

export function stageEnvironment(root: string | undefined, proxy?: SiteProxy) {
  return {
    ...blankedSandboxEnv(root),
    ...siteProxyEnv(proxy),
    ...sandboxEnv(loginMode() === "server" ? gitIdentity() : undefined),
  };
}
