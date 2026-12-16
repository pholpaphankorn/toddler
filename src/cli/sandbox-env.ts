import { blankedSandboxEnv } from "../sandbox/index.ts";
import { siteProxyEnv, type SiteProxy } from "../proxy.ts";
import { sandboxEnv } from "../gitauth.ts";

export function stageEnvironment(
  root: string | undefined,
  proxy?: SiteProxy,
  identity?: { name: string; email: string },
) {
  return {
    ...blankedSandboxEnv(root),
    ...siteProxyEnv(proxy),
    ...sandboxEnv(identity),
  };
}
