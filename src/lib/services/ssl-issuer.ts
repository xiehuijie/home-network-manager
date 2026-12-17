import { createHash, createHmac, randomBytes, X509Certificate } from "node:crypto";
import acme from "acme-client";
import { parse as parseYaml } from "yaml";

import { runAsRootScript } from "../software/adapters/debian/helpers";
import { sshHostMonitor } from "../ssh/monitor";

import { readServicesWorkspace, upsertCertificateRecord, writeCertFiles } from "./store";
import type {
  DnsProviderCredentials,
  DnsProviderId,
  ImportedDdnsGoProfile,
  ServicesWorkspaceState,
  SslCertificateRecord,
} from "./types";

const PROVIDER_LABELS: Record<DnsProviderId, string> = {
  alidns: "阿里云 DNS (AliDNS)",
  dnspod: "腾讯云 / DNSPod",
  cloudflare: "Cloudflare",
};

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

/** 拆分根域名与子域前缀（例如 `_acme-challenge.a.example.com` -> root `example.com`, rr `_acme-challenge.a`） */
function splitRootDomain(fqdn: string): { rootDomain: string; rr: string } {
  const clean = fqdn.replace(/\.$/, "").toLowerCase();
  const parts = clean.split(".");
  if (parts.length <= 2) {
    return { rootDomain: clean, rr: "@" };
  }
  const rootDomain = parts.slice(-2).join(".");
  const rr = parts.slice(0, -2).join(".");
  return { rootDomain, rr };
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
    category: "service_ops",
    reason: "读取节点 DDNS-Go 配置以复用 DNS 凭证",
  });
  const pathMatch = /__DDNS_PATH__=(.*)/.exec(res.stdout);
  const sourcePath = pathMatch?.[1]?.trim() ?? "";
  const yamlMatch = /__DDNS_YAML_BEGIN__\r?\n([\s\S]*?)__DDNS_YAML_END__/.exec(res.stdout);

  if (!sourcePath || !yamlMatch) {
    throw new Error("未在目标主机找到 ddns-go 配置文件（.ddns_go_config.yaml）。");
  }

  return parseDdnsGoYaml(yamlMatch[1], sourcePath);
}

/** 解析 ddns-go YAML 文本并提取支持的 DNS 服务商凭证 */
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
    const rawName = (item.dns?.name ?? "").trim().toLowerCase();
    let provider: DnsProviderId | null = null;
    if (rawName === "alidns" || rawName === "aliyun") provider = "alidns";
    else if (rawName === "dnspod" || rawName === "tencentcloud") provider = "dnspod";
    else if (rawName === "cloudflare") provider = "cloudflare";
    if (!provider) continue;

    const domains = [
      ...(Array.isArray(item.ipv4?.domains) ? item.ipv4.domains : []),
      ...(Array.isArray(item.ipv6?.domains) ? item.ipv6.domains : []),
    ]
      .map((d) => String(d).trim())
      .filter(Boolean);

    const id = item.dns?.id?.trim();
    const secret = item.dns?.secret?.trim();

    profiles.push({
      provider,
      providerLabel: PROVIDER_LABELS[provider],
      accessKeyId: provider === "cloudflare" ? undefined : id,
      accessKeySecret: provider === "cloudflare" ? undefined : secret,
      apiToken: provider === "cloudflare" ? secret || id : undefined,
      domains: [...new Set(domains)],
      sourcePath,
    });
  }

  return profiles;
}

// ----------------- DNS-01 TXT 记录自动化操作（Cloudflare / AliDNS / TencentCloud） -----------------

async function cfRequest<T>(
  token: string,
  path: string,
  init: RequestInit = {},
): Promise<{ success: boolean; result: T; errors?: Array<{ message?: string }> }> {
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);
  headers.set("Content-Type", "application/json");
  const res = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    ...init,
    headers,
  });
  return (await res.json()) as {
    success: boolean;
    result: T;
    errors?: Array<{ message?: string }>;
  };
}

function aliyunPercentEncode(str: string): string {
  return encodeURIComponent(str)
    .replaceAll("!", "%21")
    .replaceAll("'", "%27")
    .replaceAll("(", "%28")
    .replaceAll(")", "%29")
    .replaceAll("*", "%2A");
}

async function aliDnsRequest(
  accessKeyId: string,
  accessKeySecret: string,
  params: Record<string, string>,
): Promise<Record<string, unknown>> {
  const allParams: Record<string, string> = {
    Format: "JSON",
    Version: "2015-01-09",
    AccessKeyId: accessKeyId,
    SignatureMethod: "HMAC-SHA1",
    Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    SignatureVersion: "1.0",
    SignatureNonce: randomBytes(8).toString("hex"),
    ...params,
  };

  const canonicalQuery = Object.keys(allParams)
    .toSorted()
    .map((k) => `${aliyunPercentEncode(k)}=${aliyunPercentEncode(allParams[k])}`)
    .join("&");

  const stringToSign = `GET&%2F&${aliyunPercentEncode(canonicalQuery)}`;
  const signature = createHmac("sha1", `${accessKeySecret}&`).update(stringToSign).digest("base64");

  const url = `https://alidns.aliyuncs.com/?${canonicalQuery}&Signature=${aliyunPercentEncode(signature)}`;
  const res = await fetch(url);
  const data = (await res.json()) as Record<string, unknown>;
  if (!res.ok) {
    const msg = typeof data.Message === "string" ? data.Message : String(res.status);
    throw new Error(`阿里云 DNS API 请求失败: ${msg}`);
  }
  return data;
}

async function dnspodTokenApiRequest(
  id: string,
  token: string,
  endpoint: "Record.Create" | "Record.Remove",
  params: Record<string, string>,
): Promise<Record<string, unknown>> {
  const form = new URLSearchParams({
    login_token: `${id.trim()},${token.trim()}`,
    format: "json",
    lang: "cn",
    ...params,
  });

  const res = await fetch(`https://dnsapi.cn/${endpoint}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": "home-network-console/1.0 (acme-dns01)",
    },
    body: form.toString(),
  });

  const data = (await res.json()) as {
    status?: { code?: string; message?: string };
    record?: { id?: string | number };
  };

  if (!res.ok || data.status?.code !== "1") {
    throw new Error(
      `DNSPod Token API 错误 (${data.status?.code ?? res.status}): ${data.status?.message ?? "未知错误"}`,
    );
  }
  return data as unknown as Record<string, unknown>;
}

async function tencentDnsRequest(
  secretId: string,
  secretKey: string,
  action: string,
  payload: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const host = "dnspod.tencentcloudapi.com";
  const service = "dnspod";
  const timestamp = Math.floor(Date.now() / 1000);
  const date = new Date(timestamp * 1000).toISOString().slice(0, 10);
  const bodyStr = JSON.stringify(payload);
  const hashedPayload = createHash("sha256").update(bodyStr).digest("hex");

  const canonicalHeaders = `content-type:application/json; charset=utf-8\nhost:${host}\n`;
  const signedHeaders = "content-type;host";
  const canonicalRequest = `POST\n/\n\n${canonicalHeaders}\n${signedHeaders}\n${hashedPayload}`;

  const credentialScope = `${date}/${service}/tc3_request`;
  const stringToSign = `TC3-HMAC-SHA256\n${timestamp}\n${credentialScope}\n${createHash("sha256").update(canonicalRequest).digest("hex")}`;

  const kDate = createHmac("sha256", `TC3${secretKey}`).update(date).digest();
  const kService = createHmac("sha256", kDate).update(service).digest();
  const kSigning = createHmac("sha256", kService).update("tc3_request").digest();
  const signature = createHmac("sha256", kSigning).update(stringToSign).digest("hex");

  const authHeader = `TC3-HMAC-SHA256 Credential=${secretId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const res = await fetch(`https://${host}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      Host: host,
      "X-TC-Action": action,
      "X-TC-Version": "2021-03-23",
      "X-TC-Timestamp": String(timestamp),
      Authorization: authHeader,
    },
    body: bodyStr,
  });

  const data = (await res.json()) as { Response?: Record<string, unknown> };
  const resp = data.Response ?? {};
  if (resp.Error) {
    const errObj = resp.Error as { Message?: string };
    throw new Error(`腾讯云 DNSPod API 错误: ${errObj.Message ?? "未知错误"}`);
  }
  return resp;
}

async function createTxtRecord(
  creds: DnsProviderCredentials,
  fqdn: string,
  value: string,
): Promise<() => Promise<void>> {
  const { rootDomain, rr } = splitRootDomain(fqdn);

  if (creds.provider === "cloudflare") {
    const token = creds.apiToken?.trim();
    if (!token) throw new Error("缺少 Cloudflare API Token。");
    const zoneRes = await cfRequest<Array<{ id: string }>>(
      token,
      `/zones?name=${encodeURIComponent(rootDomain)}`,
    );
    const zoneId = zoneRes.result?.[0]?.id;
    if (!zoneId) throw new Error(`Cloudflare 中未找到域名 Zone：${rootDomain}`);

    const created = await cfRequest<{ id: string }>(token, `/zones/${zoneId}/dns_records`, {
      method: "POST",
      body: JSON.stringify({ type: "TXT", name: fqdn, content: value, ttl: 120 }),
    });
    if (!created.success || !created.result?.id) {
      throw new Error(`Cloudflare 创建 TXT 记录失败: ${created.errors?.[0]?.message ?? ""}`);
    }
    const recordId = created.result.id;
    return async () => {
      await cfRequest(token, `/zones/${zoneId}/dns_records/${recordId}`, {
        method: "DELETE",
      }).catch(() => {});
    };
  }

  if (creds.provider === "alidns") {
    if (!creds.accessKeyId || !creds.accessKeySecret) {
      throw new Error("缺少阿里云 AccessKey ID 或 Secret。");
    }
    const created = await aliDnsRequest(creds.accessKeyId, creds.accessKeySecret, {
      Action: "AddDomainRecord",
      DomainName: rootDomain,
      RR: rr,
      Type: "TXT",
      Value: value,
      TTL: "600",
    });
    const recordId =
      typeof created.RecordId === "string" || typeof created.RecordId === "number"
        ? String(created.RecordId)
        : "";
    return async () => {
      if (recordId) {
        await aliDnsRequest(creds.accessKeyId!, creds.accessKeySecret!, {
          Action: "DeleteDomainRecord",
          RecordId: recordId,
        }).catch(() => {});
      }
    };
  }

  if (creds.provider === "dnspod") {
    if (!creds.accessKeyId || !creds.accessKeySecret) {
      throw new Error("缺少 DNSPod ID/Token 或腾讯云 SecretId/SecretKey。");
    }

    // 自动兼容双协议：纯数字 ID 走 DNSPod 原生 Token API (dnsapi.cn，与 DDNS-Go 一致)；
    // 非纯数字（如 AKID...）走腾讯云 API 3.0 (dnspod.tencentcloudapi.com)。
    if (/^\d+$/.test(creds.accessKeyId.trim())) {
      const created = await dnspodTokenApiRequest(
        creds.accessKeyId,
        creds.accessKeySecret,
        "Record.Create",
        {
          domain: rootDomain,
          sub_domain: rr,
          record_type: "TXT",
          record_line: "默认",
          value,
          ttl: "600",
        },
      );
      const recordObj = created.record as { id?: string | number } | undefined;
      const recordId =
        typeof recordObj?.id === "string" || typeof recordObj?.id === "number"
          ? String(recordObj.id)
          : "";
      return async () => {
        if (recordId) {
          await dnspodTokenApiRequest(creds.accessKeyId!, creds.accessKeySecret!, "Record.Remove", {
            domain: rootDomain,
            record_id: recordId,
          }).catch(() => {});
        }
      };
    }

    const created = await tencentDnsRequest(
      creds.accessKeyId,
      creds.accessKeySecret,
      "CreateRecord",
      {
        Domain: rootDomain,
        SubDomain: rr,
        RecordType: "TXT",
        RecordLine: "默认",
        Value: value,
        TTL: 600,
      },
    );
    const recordId = Number(created.RecordId ?? 0);
    return async () => {
      if (recordId > 0) {
        await tencentDnsRequest(creds.accessKeyId!, creds.accessKeySecret!, "DeleteRecord", {
          Domain: rootDomain,
          RecordId: recordId,
        }).catch(() => {});
      }
    };
  }

  throw new Error(`不支持的 DNS 服务商：${String(creds.provider)}`);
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
        const cleanup = await createTxtRecord(certRecord.dnsCredentials!, fqdn, keyAuthorization);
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
