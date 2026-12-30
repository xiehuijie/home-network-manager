import { getDeployJobState } from "@/lib/deploy/deploy-job-manager";
import { buildNginxHttpConfig, buildNginxStreamConfig } from "@/lib/services/nginx-builder";
import { isCertificateIssuing } from "@/lib/services/ssl-issuer";
import { hasCertFiles, toPublicCertificates } from "@/lib/services/store";
import type { ServicesWorkspaceState } from "@/lib/services/types";

export function buildServicesApiPayload(state: ServicesWorkspaceState) {
  const validCertIds = new Set(
    state.certificates.filter((c) => hasCertFiles(c.id)).map((c) => c.id),
  );
  const publicCerts = toPublicCertificates(state.certificates).map((cert) => {
    if (isCertificateIssuing(cert.id)) {
      return { ...cert, status: "issuing" as const, lastError: undefined };
    }
    // 若持久化残留了 issuing 但后端已无对应任务（如服务重启），自动纠正避免卡死
    if (cert.status === "issuing") {
      return cert.hasCertFiles
        ? { ...cert, status: "valid" as const }
        : {
            ...cert,
            status: "error" as const,
            lastError: "上次签发任务因服务重启已中断，请重新签发。",
          };
    }
    return cert;
  });

  return {
    ok: true,
    state: {
      ...state,
      certificates: publicCerts,
    },
    httpConfig: buildNginxHttpConfig(state.proxies, validCertIds, {
      defaultSite: state.defaultSite,
      fallbackCertId: state.certificates.find((c) => validCertIds.has(c.id))?.id,
    }),
    streamConfig: buildNginxStreamConfig(state.streams),
    deployJob: getDeployJobState("services"),
    verifyJob: getDeployJobState("services:verify"),
  };
}
