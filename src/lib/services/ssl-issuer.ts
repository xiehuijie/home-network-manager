import { X509Certificate } from "node:crypto";
import acme from "acme-client";
import { parse as parseYaml } from "yaml";

import { runAsRootScript } from "../software/adapters/debian/helpers";
import { sshHostMonitor } from "../ssh/monitor";

import {
  createDns01TxtRecord,
  getDnsProviderLabel,
  getDnsProviderMeta,
  resolveDdnsGoProvider,
} from "./dns-providers";
import { readServicesWorkspace, upsertCertificateRecord, writeCertFiles } from "./store";
import type { ImportedDdnsGoProfile, ServicesWorkspaceState, SslCertificateRecord } from "./types";

/** 用 Node.js 原生 X509Certificate 解析 PEM 证书的签发者与有效期 */
export function parseX509Metadata(certPem: string): {
  issuer?: string;
  notBefore?: string;
  notAfter?: string;
} {
  try {
    const x509 = new X509Certificate(certPem);
    return {
      issuer: x509.issuer.replace(/\n/g, ", "),
      notBefore: new Date(x509.validFrom).toISOString(),
      notAfter: new Date(x509.validTo).toISOString(),
    };
  } catch {
    return {};
  }
}

/** 从目标 SSH 主机读取 ddns-go YAML 配置文件并提取可用的 DNS 凭证与域名 */
export async function importDdnsGoCredentialsFromHost(
  hostId: string,
): Promise<ImportedDdnsGoProfile[]> {
  const probeScript = [
    'CONF_PATH=""',
    "if command -v systemctl >/dev/null 2>&1; then",
    "  EXEC_LINE=$(systemctl show -p ExecStart --value ddns-go.service 2>/dev/null | head -n1)",
    "  CAND=$(printf '%s' \"$EXEC_LINE\" | sed -n 's/.*-c[[:space:]]\\+\\([^ ;\"]*\\).*/\\1/p')",
    '  if [ -n "$CAND" ] && [ -f "$CAND" ]; then CONF_PATH="$CAND"; fi',
    "fi",
    'if [ -z "$CONF_PATH" ]; then',
    '  for p in /root/.ddns_go_config.yaml /opt/ddns-go/.ddns_go_config.yaml /etc/ddns-go/config.yaml "$HOME/.ddns_go_config.yaml"; do',
    '    if [ -f "$p" ]; then CONF_PATH="$p"; break; fi',
    "  done",
    "fi",
    'echo "__DDNS_PATH__=$CONF_PATH"',
    'if [ -n "$CONF_PATH" ]; then',
    '  echo "__DDNS_YAML_BEGIN__"',
    '  cat "$CONF_PATH"',
    '  echo ""',
    '  echo "__DDNS_YAML_END__"',
    "fi",
  ].join("\n");

  const res = await sshHostMonitor.runCommandOnHost(hostId, runAsRootScript(probeScript), {
    category: "services",
    kind: "task",
    reason: "读取节点 DDNS-Go 配置以复用 DNS 凭证",
    metadata: { action: "SSL 证书凭证读取" },
  });
  const pathMatch = /__DDNS_PATH__=(.*)/.exec(res.stdout);
  const sourcePath = pathMatch?.[1]?.trim() ?? "";
  const yamlMatch = /__DDNS_YAML_BEGIN__\r?\n([\s\S]*?)__DDNS_YAML_END__/.exec(res.stdout);

  if (!sourcePath || !yamlMatch) {
    throw new Error("未在目标主机找到 ddns-go 配置文件（.ddns_go_config.yaml）。");
  }

  return parseDdnsGoYaml(yamlMatch[1], sourcePath);
}

/**
 * 解析 ddns-go YAML 文本并提取受支持的 9 家 DNS 服务商凭证（其他服务商一律忽略）：
 * 阿里云、阿里云 ESA、腾讯云、DnsPod、Cloudflare、华为云、百度云、火山引擎、GoDaddy。
 */
export function parseDdnsGoYaml(yamlText: string, sourcePath = ""): ImportedDdnsGoProfile[] {
  const doc = parseYaml(yamlText) as {
    dnsconf?: Array<{
      dns?: { name?: string; id?: string; secret?: string };
      ipv4?: { domains?: string[] };
      ipv6?: { domains?: string[] };
    }>;
  } | null;

  const list = Array.isArray(doc?.dnsconf) ? doc.dnsconf : [];
  const profiles: ImportedDdnsGoProfile[] = [];

  for (const item of list) {
    const provider = resolveDdnsGoProvider(item.dns?.name ?? "");
    if (!provider) continue;

    // 剥离 ddns-go 域名中可能携带的自定义参数（如 example.com?Line=default 或 sub:example.com）
    const domains = [
      ...(Array.isArray(item.ipv4?.domains) ? item.ipv4.domains : []),
      ...(Array.isArray(item.ipv6?.domains) ? item.ipv6.domains : []),
    ]
      .map((raw) => {
        const s = String(raw).trim().split("?")[0] ?? "";
        // 兼容 ddns-go 冒号分隔自定义主域语法（如 sub:example.com -> sub.example.com）
        const colonParts = s.split(":").filter(Boolean);
        return colonParts.length === 2 ? `${colonParts[0]}.${colonParts[1]}` : s;
      })
      .filter(Boolean);

    const id = item.dns?.id?.trim();
    const secret = item.dns?.secret?.trim();
    const meta = getDnsProviderMeta(provider);
    const isTokenOnly = meta?.authMode === "token";

    profiles.push({
      provider,
      providerLabel: getDnsProviderLabel(provider),
      accessKeyId: isTokenOnly ? undefined : id,
      accessKeySecret: isTokenOnly ? undefined : secret,
      apiToken: isTokenOnly ? secret || id : undefined,
      domains: [...new Set(domains)],
      sourcePath,
    });
  }

  return profiles;
}

const globalForIssuance = globalThis as unknown as {
  __hncIssuingCertTasks?: Map<string, Promise<void>>;
};

const issuingCertTasks: Map<string, Promise<void>> = globalForIssuance.__hncIssuingCertTasks ??
(globalForIssuance.__hncIssuingCertTasks = new Map<string, Promise<void>>());

/** 查询指定证书当前是否在后端异步签发中 */
export function isCertificateIssuing(certId: string): boolean {
  return issuingCertTasks.has(certId);
}

/**
 * 在后端异步启动 ACME 证书签发任务并立即持久化 `status: "issuing"`，
 * 浏览器刷新或切换页面后均可从后端实时获取真实签发状态。
 */
export function startAcmeCertificateIssuance(certId: string): ServicesWorkspaceState {
  const state = readServicesWorkspace();
  const certRecord = state.certificates.find((c) => c.id === certId);
  if (!certRecord) {
    throw new Error("未找到指定的证书配置。");
  }
  if (certRecord.source !== "acme") {
    throw new Error("该证书为手动上传模式，不支持自动 ACME 签发。");
  }
  if (!certRecord.dnsCredentials) {
    throw new Error("请先配置 DNS 服务商凭证（或从 DDNS-Go 导入）后再签发证书。");
  }

  if (issuingCertTasks.has(certId)) {
    return state;
  }

  const { state: nextState } = upsertCertificateRecord({
    ...certRecord,
    status: "issuing",
    lastError: undefined,
  });

  const task = issueAcmeCertificate(certId)
    .then(() => undefined)
    .catch(() => undefined)
    .finally(() => {
      issuingCertTasks.delete(certId);
    });

  issuingCertTasks.set(certId, task);
  return nextState;
}

/**
 * 由当前 Node 后端通过 ACME v2 (Let's Encrypt) DNS-01 单一签发 SSL 证书，
 * 签发完成后持久化到 `data/certs/<certId>/`，供后续统一推送到所有 Nginx 节点。
 */
export async function issueAcmeCertificate(certId: string): Promise<SslCertificateRecord> {
  const state = readServicesWorkspace();
  const certRecord = state.certificates.find((c) => c.id === certId);
  if (!certRecord) {
    throw new Error("未找到指定的证书配置。");
  }
  if (certRecord.source !== "acme") {
    throw new Error("该证书为手动上传模式，不支持自动 ACME 签发。");
  }
  if (!certRecord.dnsCredentials) {
    throw new Error("请先配置 DNS 服务商凭证（或从 DDNS-Go 导入）后再签发证书。");
  }

  const cleanupCallbacks: Array<() => Promise<void>> = [];

  try {
    const accountKey = await acme.crypto.createPrivateKey();
    const client = new acme.Client({
      directoryUrl: acme.directory.letsencrypt.production,
      accountKey,
    });

    const [keyBuf, csr] = await acme.crypto.createCsr({
      commonName: certRecord.domains[0],
      altNames: certRecord.domains,
    });

    const certPem = await client.auto({
      csr,
      email: certRecord.email || undefined,
      termsOfServiceAgreed: true,
      challengePriority: ["dns-01"],
      skipChallengeVerification: false,
      challengeCreateFn: async (authz, _challenge, keyAuthorization) => {
        const domain = authz.identifier.value.replace(/^\*\./, "");
        const fqdn = `_acme-challenge.${domain}`;
        const cleanup = await createDns01TxtRecord(
          certRecord.dnsCredentials!,
          fqdn,
          keyAuthorization,
        );
        cleanupCallbacks.push(cleanup);
        // 等待 DNS TXT 记录在全球递归解析器生效
        await new Promise((resolve) => setTimeout(resolve, 15_000));
      },
      challengeRemoveFn: async () => {
        while (cleanupCallbacks.length > 0) {
          const fn = cleanupCallbacks.pop();
          if (fn) await fn();
        }
      },
    });

    const keyPem = keyBuf.toString("utf8");
    writeCertFiles(certRecord.id, certPem, keyPem);
    const meta = parseX509Metadata(certPem);

    const { cert } = upsertCertificateRecord({
      ...certRecord,
      status: "valid",
      issuer: meta.issuer ?? "Let's Encrypt",
      notBefore: meta.notBefore,
      notAfter: meta.notAfter,
      lastIssuedAt: new Date().toISOString(),
      lastError: undefined,
    });
    return cert;
  } catch (err) {
    while (cleanupCallbacks.length > 0) {
      const fn = cleanupCallbacks.pop();
      if (fn) await fn();
    }
    const message = err instanceof Error ? err.message : "ACME 证书签发失败";
    upsertCertificateRecord({
      ...certRecord,
      status: "error",
      lastError: message,
    });
    throw new Error(message);
  }
}
