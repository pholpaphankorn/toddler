// Owns the environment overlay that sandbox stages and doctor share: the blanked environment, the site proxy and the git identity; leaves the rules for each overlay to their own modules.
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
