import { getDeployJobState } from "@/lib/deploy/deploy-job-manager";

import { buildMihomoConfigYaml } from "./config-builder";
import type { TransparentProxyWorkspaceState } from "./types";

export function buildProxyApiPayload(state: TransparentProxyWorkspaceState) {
  return {
    ok: true,
    state,
    configYaml: buildMihomoConfigYaml(state),
    deployJob: getDeployJobState("proxy"),
    verifyJob: getDeployJobState("proxy:verify"),
  };
}
