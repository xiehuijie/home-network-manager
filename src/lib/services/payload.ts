import { buildNginxHttpConfig, buildNginxStreamConfig } from "@/lib/services/nginx-builder";
import { hasCertFiles, toPublicCertificates } from "@/lib/services/store";
import type { ServicesWorkspaceState } from "@/lib/services/types";

export function buildServicesApiPayload(state: ServicesWorkspaceState) {
  const validCertIds = new Set(
    state.certificates.filter((c) => hasCertFiles(c.id)).map((c) => c.id),
  );
  return {
    ok: true,
    state: {
      ...state,
      certificates: toPublicCertificates(state.certificates),
    },
    httpConfig: buildNginxHttpConfig(state.proxies, validCertIds),
    streamConfig: buildNginxStreamConfig(state.streams),
  };
}
