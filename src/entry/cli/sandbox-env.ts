// Owns the environment overlay that sandbox stages and doctor share: the blanked environment, the site proxy and the git identity; leaves the rules for each overlay to their own modules.
import { blankedSandboxEnv } from "../../infrastructure/sandbox/index.ts";
import {
  siteProxyEnv,
  type SiteProxy,
} from "../../infrastructure/sandbox/index.ts";
import { gitIdentity, sandboxEnv } from "../../adapters/forge/index.ts";
import { loginMode } from "../../infrastructure/utils/index.ts";

export function stageEnvironment(root: string | undefined, proxy?: SiteProxy) {
  return {
    ...blankedSandboxEnv(root),
    ...siteProxyEnv(proxy),
    ...sandboxEnv(loginMode() === "server" ? gitIdentity() : undefined),
  };
}
