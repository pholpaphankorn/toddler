// Owns how a delivery is routed for both forges: a plain push to the base, or a push and a request; leaves each forge's request and issue calls to its forge class.
import { type Config } from "../../domain/config/index.ts";
import { type Command } from "../../infrastructure/utils/index.ts";
import type { Delivered, Delivery } from "./index.ts";
import { deliverPush } from "./push.ts";
import { deliverRequest } from "./request.ts";

// With no request to say "Closes #N", landing by push closes the forge issue itself. A job that already has a request (adopted before the switch to push) stays on the request path.
export function landsByPush(
  config: Config,
  job: { pr?: string; hold?: boolean },
) {
  return config.landing === "push" && !job.pr && !job.hold;
}

export function deliverJob(
  forge: Parameters<typeof deliverRequest>[0],
  config: Config,
  git: Command,
  root: string,
  input: Delivery,
): Promise<Delivered> {
  const byPush = landsByPush(config, input);
  const target = byPush ? input.base : input.branch;
  const push = () =>
    git("git", ["push", config.remote, `${input.sha}:refs/heads/${target}`], {
      cwd: root,
    });
  return byPush
    ? deliverPush(push, input)
    : deliverRequest(
        forge,
        push,
        config.landing !== "hold" && !input.hold,
        input,
      );
}
