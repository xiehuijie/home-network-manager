import { X509Certificate } from "node:crypto";
import { Resolver } from "node:dns/promises";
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

    // 剥离 ddns-go 域名中可能携带的自定义参数（如 example.com?Line=default 或 sub:example.com / @:example.com）
    const domains = [
      ...(Array.isArray(item.ipv4?.domains) ? item.ipv4.domains : []),
      ...(Array.isArray(item.ipv6?.domains) ? item.ipv6.domains : []),
    ]
      .map((raw) => {
        const s = (String(raw).trim().split("?")[0] ?? "").trim();
        if (!s) return "";
        // 兼容 ddns-go 冒号分隔自定义主域语法（如 sub:example.com -> sub.example.com，@:example.com / :example.com -> example.com）
        const colonIdx = s.indexOf(":");
        if (colonIdx !== -1) {
          const sub = s.slice(0, colonIdx).trim();
          const root = s.slice(colonIdx + 1).trim();
          if (!root) return "";
          if (!sub || sub === "@") return root;
          return `${sub}.${root}`;
        }
        return s;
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
  __hncAutoRenewLastAttempt?: Map<string, number>;
  __hncAutoRenewSchedulerStarted?: boolean;
};

const issuingCertTasks: Map<string, Promise<void>> = globalForIssuance.__hncIssuingCertTasks ??
(globalForIssuance.__hncIssuingCertTasks = new Map<string, Promise<void>>());

const autoRenewLastAttempt: Map<string, number> =
  globalForIssuance.__hncAutoRenewLastAttempt ??
  (globalForIssuance.__hncAutoRenewLastAttempt = new Map<string, number>());

/** 到期前 7 天触发自动续签 */
export const AUTO_RENEW_BEFORE_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000;
const AUTO_RENEW_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const AUTO_RENEW_RETRY_COOLDOWN_MS = 6 * 60 * 60 * 1000;

/** 查询指定证书当前是否在后端异步签发中 */
export function isCertificateIssuing(certId: string): boolean {
  return issuingCertTasks.has(certId);
}

/**
 * 判断指定证书是否满足「到期前 7 日自动续签」条件：
 * 仅对已配置 DNS 凭证、开启 autoRenew（默认 true）且已有到期时间的 ACME 证书生效。
 */
export function shouldAutoRenewCertificate(
  cert: SslCertificateRecord,
  nowMs = Date.now(),
): boolean {
  if (cert.source !== "acme") return false;
  if (cert.autoRenew === false) return false;
  if (!cert.dnsCredentials) return false;
  if (!cert.notAfter) return false;
  const expiryMs = Date.parse(cert.notAfter);
  if (!Number.isFinite(expiryMs)) return false;
  return expiryMs - nowMs <= AUTO_RENEW_BEFORE_EXPIRY_MS;
}

/**
 * 扫描所有证书，对满足到期前 7 日自动续签条件的 ACME 证书启动后台续签任务。
 * 返回本次触发续签的证书 ID 列表。
 */
export function runAutoRenewCheck(nowMs = Date.now()): string[] {
  const state = readServicesWorkspace();
  const triggered: string[] = [];

  for (const cert of state.certificates) {
    if (!shouldAutoRenewCertificate(cert, nowMs)) continue;
    if (isCertificateIssuing(cert.id)) continue;

    const lastAttempt = autoRenewLastAttempt.get(cert.id) ?? 0;
    if (nowMs - lastAttempt < AUTO_RENEW_RETRY_COOLDOWN_MS) continue;

    autoRenewLastAttempt.set(cert.id, nowMs);
    try {
      startAcmeCertificateIssuance(cert.id);
      triggered.push(cert.id);
    } catch {
      // 忽略单条证书配置异常，继续检查其余证书
    }
  }

  return triggered;
}

/**
 * 启动全局 ACME 证书自动续签后台调度器（每 6 小时检查一次，启动 30 秒后首次检查）。
 */
export function ensureCertAutoRenewSchedulerStarted(): void {
  if (globalForIssuance.__hncAutoRenewSchedulerStarted) return;
  globalForIssuance.__hncAutoRenewSchedulerStarted = true;

  const initialTimer = setTimeout(() => {
    try {
      runAutoRenewCheck();
    } catch {
      // ignore scheduler error
    }
  }, 30_000);
  initialTimer.unref();

  const intervalTimer = setInterval(() => {
    try {
      runAutoRenewCheck();
    } catch {
      // ignore scheduler error
    }
  }, AUTO_RENEW_CHECK_INTERVAL_MS);
  intervalTimer.unref();
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * 将证书 PEM 与私钥 PEM 打包为无压缩标准 ZIP（零外部依赖），
 * 方便用户一键下载并直接部署到 Nginx / 其他反向代理。
 */
export function buildCertZipBuffer(files: Array<{ name: string; content: string }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, "utf8");
    const dataBuf = Buffer.from(file.content, "utf8");
    const checksum = crc32(dataBuf);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(0, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(dataBuf.length, 18);
    localHeader.writeUInt32LE(dataBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, dataBuf);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(dataBuf.length, 20);
    centralHeader.writeUInt32LE(dataBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + dataBuf.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

/** 查询当前是否存在正在执行中的 ACME 证书签发任务 */
export function hasIssuingCertificates(): boolean {
  return issuingCertTasks.size > 0;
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

const PUBLIC_DNS_SERVERS = ["119.29.29.29", "223.5.5.5", "8.8.8.8", "1.1.1.1"];

const DOH_JSON_ENDPOINTS = ["https://doh.pub/dns-query", "https://dns.alidns.com/resolve"];

function stripTxtQuotes(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/**
 * 查找指定 FQDN 对应权威 DNS 服务器的 IPv4 地址列表，避免本地路由器/ISP 递归缓存干扰。
 */
async function resolveAuthoritativeNsIps(fqdn: string): Promise<string[]> {
  const lookupResolver = new Resolver();
  lookupResolver.setServers(PUBLIC_DNS_SERVERS);

  const labels = fqdn.replace(/\.$/, "").toLowerCase().split(".").filter(Boolean);
  for (let i = 0; i <= labels.length - 2; i += 1) {
    const candidate = labels.slice(i).join(".");
    try {
      const nsHosts = await lookupResolver.resolveNs(candidate);
      if (!nsHosts.length) continue;

      const ipLists = await Promise.all(
        nsHosts.slice(0, 4).map((host) => lookupResolver.resolve4(host).catch(() => [])),
      );
      const ips = [...new Set(ipLists.flat().filter(Boolean))];
      if (ips.length > 0) return ips;
    } catch {
      // 继续向上级域名查找 NS
    }
  }
  return [];
}

async function queryTxtViaResolver(servers: string[], fqdn: string): Promise<string[]> {
  if (servers.length === 0) return [];
  const resolver = new Resolver();
  resolver.setServers(servers);
  try {
    const records = await resolver.resolveTxt(fqdn);
    return records.map((chunks) => chunks.join(""));
  } catch {
    return [];
  }
}

async function queryTxtViaDoh(fqdn: string): Promise<string[]> {
  const values: string[] = [];
  for (const endpoint of DOH_JSON_ENDPOINTS) {
    try {
      const url = `${endpoint}?name=${encodeURIComponent(fqdn)}&type=TXT`;
      const res = await fetch(url, {
        headers: { Accept: "application/dns-json" },
        signal: AbortSignal.timeout(5_000),
      });
      if (!res.ok) continue;
      const data = (await res.json()) as {
        Answer?: Array<{ type?: number; data?: string }>;
      };
      for (const ans of data.Answer ?? []) {
        if (ans.type === 16 && typeof ans.data === "string") {
          values.push(stripTxtQuotes(ans.data));
        }
      }
      if (values.length > 0) return values;
    } catch {
      // 忽略单个 DoH 端点异常，尝试下一个
    }
  }
  return values;
}

/**
 * 轮询权威 NS 与公共 DNS/DoH，确认 ACME DNS-01 TXT 记录已实际生效，
 * 避免固定 sleep 过短或本地 DNS 缓存导致 acme-client 误报 TXT record not found。
 */
export async function waitForDnsTxtPropagation(
  fqdn: string,
  expectedValue: string,
  options: { timeoutMs?: number; intervalMs?: number; initialDelayMs?: number } = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 120_000;
  const intervalMs = options.intervalMs ?? 5_000;
  const initialDelayMs = options.initialDelayMs ?? 5_000;

  if (initialDelayMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, initialDelayMs));
  }

  const authoritativeIps = await resolveAuthoritativeNsIps(fqdn);
  const deadline = Date.now() + timeoutMs;

  while (Date.now() <= deadline) {
    // 1. 优先直连权威 NS 校验（绕过本地与公共递归缓存，尤其适配 *.domain + domain 同名多 TXT 场景）
    if (authoritativeIps.length > 0) {
      const authValues = await queryTxtViaResolver(authoritativeIps, fqdn);
      if (authValues.includes(expectedValue)) {
        // 权威 NS 已生效，额外等待 5s 便于 Let's Encrypt 全球多视角节点同步
        await new Promise((resolve) => setTimeout(resolve, 5_000));
        return;
      }
    }

    // 2. 公共 DoH 兜底（应对宿主机防火墙/代理拦截 UDP 53 的情况）
    const dohValues = await queryTxtViaDoh(fqdn);
    if (dohValues.includes(expectedValue)) {
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      return;
    }

    // 3. 公共递归 DNS 兜底
    const pubValues = await queryTxtViaResolver(PUBLIC_DNS_SERVERS, fqdn);
    if (pubValues.includes(expectedValue)) {
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      return;
    }

    if (Date.now() + intervalMs > deadline) break;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }

  throw new Error(
    `DNS TXT 记录未在 ${Math.round(timeoutMs / 1000)} 秒内生效（${fqdn}），请检查 DNS 服务商凭证、域名归属与解析生效状态。`,
  );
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

  // 按单条 challenge（fqdn + keyAuthorization）独立管理清理函数，
  // 防止 *.example.com 与 example.com 并发校验时，先完成的 challenge 误删另一条仍在校验中的 TXT 记录。
  const cleanupMap = new Map<string, () => Promise<void>>();
  const cleanupAllRemaining = async () => {
    const entries = [...cleanupMap.entries()];
    cleanupMap.clear();
    for (const [, fn] of entries) {
      await fn().catch(() => {});
    }
  };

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
      // 我们已在 challengeCreateFn 中通过权威 NS / DoH 轮询确认 TXT 记录生效，
      // 跳过 acme-client 内置的单次本地 DNS 预检，避免本地 DNS 缓存或并发多 TXT 场景误报 TXT record not found。
      skipChallengeVerification: true,
      challengeCreateFn: async (authz, _challenge, keyAuthorization) => {
        const domain = authz.identifier.value.replace(/^\*\./, "");
        const fqdn = `_acme-challenge.${domain}`;
        const cleanupKey = `${fqdn}:${keyAuthorization}`;
        const cleanup = await createDns01TxtRecord(
          certRecord.dnsCredentials!,
          fqdn,
          keyAuthorization,
        );
        cleanupMap.set(cleanupKey, cleanup);
        await waitForDnsTxtPropagation(fqdn, keyAuthorization);
      },
      challengeRemoveFn: async (authz, _challenge, keyAuthorization) => {
        const domain = authz.identifier.value.replace(/^\*\./, "");
        const fqdn = `_acme-challenge.${domain}`;
        const cleanupKey = `${fqdn}:${keyAuthorization}`;
        const fn = cleanupMap.get(cleanupKey);
        if (fn) {
          cleanupMap.delete(cleanupKey);
          await fn().catch(() => {});
        }
      },
    });

    await cleanupAllRemaining();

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
    await cleanupAllRemaining();
    const message = err instanceof Error ? err.message : "ACME 证书签发失败";
    upsertCertificateRecord({
      ...certRecord,
      status: "error",
      lastError: message,
    });
    throw new Error(message);
  }
}
