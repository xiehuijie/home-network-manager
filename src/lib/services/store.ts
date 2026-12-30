import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import {
  appendDeployHistory,
  createDeployHistoryEntry,
  type ConfigFileSnapshot,
} from "../deploy/history-types";
import { resolveDataPath } from "../storage/data-dir";
import { atomicWriteFileSync, JsonFileStore } from "../storage/json-store";
import { DATA_FILES } from "../storage/registry";
import {
  normalizeDefaultSite,
  normalizeIpAccessControl,
  validateDefaultSite,
  validateIpAccessControl,
} from "./access-control";
import type {
  DefaultSiteSettings,
  DnsProviderCredentials,
  DnsProviderId,
  NginxHostCapability,
  ProxyServiceConfig,
  ServiceLogCollectSummary,
  ServiceNodeDeployResult,
  ServicesWorkspaceState,
  SslCertificatePublic,
  SslCertificateRecord,
  StreamForwardConfig,
  StreamProtocol,
} from "./types";

export function getCertDir(certId: string): string {
  return resolveDataPath(DATA_FILES.certsDir, certId);
}

export function hasCertFiles(certId: string): boolean {
  const dir = getCertDir(certId);
  return existsSync(join(dir, "fullchain.pem")) && existsSync(join(dir, "privkey.pem"));
}

export function readCertFiles(certId: string): { certPem: string; keyPem: string } | null {
  if (!hasCertFiles(certId)) return null;
  const dir = getCertDir(certId);
  return {
    certPem: readFileSync(join(dir, "fullchain.pem"), "utf8"),
    keyPem: readFileSync(join(dir, "privkey.pem"), "utf8"),
  };
}

export function writeCertFiles(certId: string, certPem: string, keyPem: string): void {
  const dir = getCertDir(certId);
  atomicWriteFileSync(join(dir, "fullchain.pem"), certPem, { mode: 0o644 });
  atomicWriteFileSync(join(dir, "privkey.pem"), keyPem, { mode: 0o600 });
}

export function deleteCertFiles(certId: string): void {
  const dir = getCertDir(certId);
  if (existsSync(dir)) {
    rmSync(dir, { recursive: true, force: true });
  }
}

function createDefaultWorkspace(): ServicesWorkspaceState {
  return {
    version: 1,
    targetHostIds: [],
    capabilities: {},
    proxies: [],
    streams: [],
    certificates: [],
    defaultSite: { enabled: true, mode: "built-in" },
    updatedAt: new Date().toISOString(),
  };
}

const servicesStore = new JsonFileStore<ServicesWorkspaceState>({
  filename: DATA_FILES.servicesGateway,
  createDefault: createDefaultWorkspace,
  normalize: (raw) => {
    const parsed = (raw && typeof raw === "object" ? raw : {}) as Partial<ServicesWorkspaceState>;
    return {
      version: typeof parsed.version === "number" ? parsed.version : 1,
      targetHostIds: Array.isArray(parsed.targetHostIds) ? parsed.targetHostIds : [],
      capabilities:
        parsed.capabilities && typeof parsed.capabilities === "object" ? parsed.capabilities : {},
      proxies: Array.isArray(parsed.proxies)
        ? parsed.proxies.map((p) => ({
            ...p,
            accessControl: normalizeIpAccessControl(p?.accessControl),
          }))
        : [],
      streams: Array.isArray(parsed.streams)
        ? parsed.streams.map((s) => ({
            ...s,
            accessControl: normalizeIpAccessControl(s?.accessControl),
          }))
        : [],
      certificates: Array.isArray(parsed.certificates) ? parsed.certificates : [],
      defaultSite: normalizeDefaultSite(parsed.defaultSite),
      lastDeploy: parsed.lastDeploy,
      deployHistory: Array.isArray(parsed.deployHistory) ? parsed.deployHistory : [],
      lastCollect: parsed.lastCollect,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
    };
  },
});

export function readServicesWorkspace(): ServicesWorkspaceState {
  return servicesStore.read();
}

/**
 * 清理已删除 SSH 主机在服务管理工作区中的残留网关勾选与能力缓存。
 */
export function pruneOrphanedServiceHosts(validHostIds: Set<string>): ServicesWorkspaceState {
  const state = readServicesWorkspace();
  const nextIds = state.targetHostIds.filter((id) => validHostIds.has(id));
  const nextCapabilities: Record<string, NginxHostCapability> = {};
  let capChanged = false;
  for (const [hostId, cap] of Object.entries(state.capabilities)) {
    if (validHostIds.has(hostId)) {
      nextCapabilities[hostId] = cap;
    } else {
      capChanged = true;
    }
  }
  if (nextIds.length === state.targetHostIds.length && !capChanged) {
    return state;
  }
  return writeServicesWorkspace({
    ...state,
    targetHostIds: nextIds,
    capabilities: nextCapabilities,
    updatedAt: new Date().toISOString(),
  });
}

function writeServicesWorkspace(state: ServicesWorkspaceState): ServicesWorkspaceState {
  servicesStore.write(state);
  return state;
}

export function toPublicCertificates(certs: SslCertificateRecord[]): SslCertificatePublic[] {
  return certs.map((c) => {
    const creds = c.dnsCredentials;
    return {
      ...c,
      hasCertFiles: hasCertFiles(c.id),
      hasDnsCredentials: Boolean(
        creds &&
        (creds.apiToken ||
          (creds.accessKeyId && creds.accessKeySecret) ||
          (creds.provider === "godaddy" && creds.accessKeySecret)),
      ),
    };
  });
}

export function setTargetGatewayHosts(hostIds: string[]): ServicesWorkspaceState {
  const state = readServicesWorkspace();
  const uniqueIds = [...new Set(hostIds.map((id) => id.trim()).filter(Boolean))];
  return writeServicesWorkspace({
    ...state,
    version: state.version + 1,
    targetHostIds: uniqueIds,
    updatedAt: new Date().toISOString(),
  });
}

export function updateDefaultSiteSettings(input: unknown): ServicesWorkspaceState {
  const state = readServicesWorkspace();
  const defaultSite: DefaultSiteSettings = validateDefaultSite(input, state.certificates);
  return writeServicesWorkspace({
    ...state,
    version: state.version + 1,
    defaultSite,
    updatedAt: new Date().toISOString(),
  });
}

export function upsertProxyService(input: {
  id?: string;
  name: string;
  enabled?: boolean;
  domains: string[];
  listenPort?: number;
  upstreamScheme?: "http" | "https";
  upstreamHost: string;
  upstreamPort: number;
  websocketSupport?: boolean;
  sslEnabled?: boolean;
  sslCertId?: string;
  forceHttps?: boolean;
  http2?: boolean;
  hsts?: boolean;
  clientMaxBodySize?: string;
  customNginxConfig?: string;
  accessControl?: unknown;
}): { state: ServicesWorkspaceState; proxy: ProxyServiceConfig } {
  const state = readServicesWorkspace();
  const name = input.name.trim();
  const domains = input.domains.map((d) => d.trim()).filter(Boolean);
  const upstreamHost = input.upstreamHost.trim();
  const upstreamPort = Number(input.upstreamPort);

  if (!name) throw new Error("请输入服务名称。");
  if (domains.length === 0) throw new Error("请至少填写一个访问域名。");
  if (!upstreamHost) throw new Error("请输入目标内网服务地址。");
  if (!Number.isInteger(upstreamPort) || upstreamPort < 1 || upstreamPort > 65535) {
    throw new Error("目标端口必须在 1-65535 之间。");
  }

  const now = new Date().toISOString();
  const existing = input.id ? state.proxies.find((p) => p.id === input.id) : undefined;
  const sslEnabled = input.sslEnabled ?? existing?.sslEnabled ?? false;
  const listenPort = Number(input.listenPort) || (sslEnabled ? 443 : 80);

  const proxy: ProxyServiceConfig = {
    id: existing?.id ?? randomUUID(),
    name,
    enabled: input.enabled ?? existing?.enabled ?? true,
    domains,
    listenPort,
    upstreamScheme: input.upstreamScheme ?? existing?.upstreamScheme ?? "http",
    upstreamHost,
    upstreamPort,
    websocketSupport: input.websocketSupport ?? existing?.websocketSupport ?? true,
    sslEnabled,
    sslCertId: sslEnabled ? input.sslCertId?.trim() || existing?.sslCertId : undefined,
    forceHttps: input.forceHttps ?? existing?.forceHttps ?? sslEnabled,
    http2: input.http2 ?? existing?.http2 ?? sslEnabled,
    hsts: input.hsts ?? existing?.hsts ?? false,
    clientMaxBodySize: input.clientMaxBodySize?.trim() || existing?.clientMaxBodySize || "100m",
    customNginxConfig: input.customNginxConfig?.trim() || undefined,
    accessControl: validateIpAccessControl(input.accessControl ?? existing?.accessControl),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };

  const nextProxies = existing
    ? state.proxies.map((p) => (p.id === existing.id ? proxy : p))
    : [...state.proxies, proxy];

  const next = writeServicesWorkspace({
    ...state,
    version: state.version + 1,
    proxies: nextProxies,
    updatedAt: now,
  });

  return { state: next, proxy };
}

export function deleteProxyService(id: string): ServicesWorkspaceState {
  const state = readServicesWorkspace();
  return writeServicesWorkspace({
    ...state,
    version: state.version + 1,
    proxies: state.proxies.filter((p) => p.id !== id),
    updatedAt: new Date().toISOString(),
  });
}

export function upsertStreamForward(input: {
  id?: string;
  name: string;
  enabled?: boolean;
  listenPort: number;
  protocol?: StreamProtocol;
  upstreamHost: string;
  upstreamPort: number;
  proxyTimeout?: string;
  accessControl?: unknown;
}): { state: ServicesWorkspaceState; stream: StreamForwardConfig } {
  const state = readServicesWorkspace();
  const name = input.name.trim();
  const listenPort = Number(input.listenPort);
  const upstreamHost = input.upstreamHost.trim();
  const upstreamPort = Number(input.upstreamPort);

  if (!name) throw new Error("请输入端口转发名称。");
  if (!Number.isInteger(listenPort) || listenPort < 1 || listenPort > 65535) {
    throw new Error("监听端口必须在 1-65535 之间。");
  }
  if (!upstreamHost) throw new Error("请输入目标内网地址。");
  if (!Number.isInteger(upstreamPort) || upstreamPort < 1 || upstreamPort > 65535) {
    throw new Error("目标端口必须在 1-65535 之间。");
  }

  const now = new Date().toISOString();
  const existing = input.id ? state.streams.find((s) => s.id === input.id) : undefined;
  const stream: StreamForwardConfig = {
    id: existing?.id ?? randomUUID(),
    name,
    enabled: input.enabled ?? existing?.enabled ?? true,
    listenPort,
    protocol: input.protocol ?? existing?.protocol ?? "tcp",
    upstreamHost,
    upstreamPort,
    proxyTimeout: input.proxyTimeout?.trim() || existing?.proxyTimeout || "300s",
    accessControl: validateIpAccessControl(input.accessControl ?? existing?.accessControl),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };

  const nextStreams = existing
    ? state.streams.map((s) => (s.id === existing.id ? stream : s))
    : [...state.streams, stream];

  const next = writeServicesWorkspace({
    ...state,
    version: state.version + 1,
    streams: nextStreams,
    updatedAt: now,
  });

  return { state: next, stream };
}

export function deleteStreamForward(id: string): ServicesWorkspaceState {
  const state = readServicesWorkspace();
  return writeServicesWorkspace({
    ...state,
    version: state.version + 1,
    streams: state.streams.filter((s) => s.id !== id),
    updatedAt: new Date().toISOString(),
  });
}

export function upsertCertificateRecord(input: {
  id?: string;
  name: string;
  domains: string[];
  source: "acme" | "manual";
  email?: string;
  dnsProvider?: DnsProviderId;
  dnsCredentials?: DnsProviderCredentials;
  autoRenew?: boolean;
  certPem?: string;
  keyPem?: string;
  status?: SslCertificateRecord["status"];
  issuer?: string;
  notBefore?: string;
  notAfter?: string;
  lastIssuedAt?: string;
  lastError?: string;
}): { state: ServicesWorkspaceState; cert: SslCertificateRecord } {
  const state = readServicesWorkspace();
  const name = input.name.trim();
  const domains = input.domains.map((d) => d.trim()).filter(Boolean);
  if (!name) throw new Error("请输入证书名称。");
  if (domains.length === 0) throw new Error("请至少填写一个证书域名。");

  const now = new Date().toISOString();
  const existing = input.id ? state.certificates.find((c) => c.id === input.id) : undefined;
  const id = existing?.id ?? randomUUID();

  if (input.certPem && input.keyPem) {
    writeCertFiles(id, input.certPem, input.keyPem);
  }

  const cert: SslCertificateRecord = {
    id,
    name,
    domains,
    source: input.source,
    email: input.email?.trim() || existing?.email,
    dnsProvider: input.dnsProvider ?? existing?.dnsProvider,
    dnsCredentials: input.dnsCredentials ?? existing?.dnsCredentials,
    autoRenew:
      input.source === "acme" ? (input.autoRenew ?? existing?.autoRenew ?? true) : undefined,
    status: input.status ?? (hasCertFiles(id) ? "valid" : "pending"),
    issuer: input.issuer ?? existing?.issuer,
    notBefore: input.notBefore ?? existing?.notBefore,
    notAfter: input.notAfter ?? existing?.notAfter,
    lastIssuedAt: input.lastIssuedAt ?? existing?.lastIssuedAt,
    lastError: input.lastError,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };

  const nextCerts = existing
    ? state.certificates.map((c) => (c.id === existing.id ? cert : c))
    : [...state.certificates, cert];

  const next = writeServicesWorkspace({
    ...state,
    version: state.version + 1,
    certificates: nextCerts,
    updatedAt: now,
  });

  return { state: next, cert };
}

export function setCertificateAutoRenew(id: string, autoRenew: boolean): ServicesWorkspaceState {
  const state = readServicesWorkspace();
  const existing = state.certificates.find((c) => c.id === id);
  if (!existing) {
    throw new Error("未找到指定的证书配置。");
  }
  if (existing.source !== "acme") {
    throw new Error("仅 ACME 自动签发证书支持自动续签。");
  }
  const now = new Date().toISOString();
  return writeServicesWorkspace({
    ...state,
    version: state.version + 1,
    certificates: state.certificates.map((c) =>
      c.id === id ? { ...c, autoRenew, updatedAt: now } : c,
    ),
    updatedAt: now,
  });
}

export function deleteCertificateRecord(id: string): ServicesWorkspaceState {
  const state = readServicesWorkspace();
  deleteCertFiles(id);
  return writeServicesWorkspace({
    ...state,
    version: state.version + 1,
    certificates: state.certificates.filter((c) => c.id !== id),
    proxies: state.proxies.map((p) =>
      p.sslCertId === id ? { ...p, sslEnabled: false, sslCertId: undefined } : p,
    ),
    defaultSite:
      state.defaultSite.sslCertId === id
        ? { ...state.defaultSite, sslCertId: undefined }
        : state.defaultSite,
    updatedAt: new Date().toISOString(),
  });
}

export function saveServiceDeployResults(
  results: ServiceNodeDeployResult[],
  files: ConfigFileSnapshot[] = [],
): ServicesWorkspaceState {
  const state = readServicesWorkspace();
  const deployedAt = new Date().toISOString();
  const overallOk = results.length > 0 && results.every((r) => r.ok);
  const okCount = results.filter((r) => r.ok).length;
  const entry = createDeployHistoryEntry({
    module: "services",
    deployedAt,
    overallOk,
    summary: overallOk
      ? `成功下发 Nginx 配置至 ${okCount}/${results.length} 台节点`
      : `部分失败：成功 ${okCount}/${results.length} 台 Nginx 节点`,
    nodeResults: results.map((r) => ({
      hostId: r.hostId,
      hostName: r.hostName,
      ok: r.ok,
      stdout: r.log,
      error: r.error,
    })),
    files,
  });

  return writeServicesWorkspace({
    ...state,
    lastDeploy: {
      deployedAt,
      overallOk,
      results,
    },
    deployHistory: appendDeployHistory(state.deployHistory, entry),
    updatedAt: deployedAt,
  });
}

export function saveLogCollectSummary(summary: ServiceLogCollectSummary): ServicesWorkspaceState {
  const state = readServicesWorkspace();
  return writeServicesWorkspace({
    ...state,
    lastCollect: summary,
    updatedAt: new Date().toISOString(),
  });
}

export function saveNginxNodeCapabilities(
  updates: Record<string, NginxHostCapability>,
): ServicesWorkspaceState {
  const state = readServicesWorkspace();
  return writeServicesWorkspace({
    ...state,
    capabilities: {
      ...state.capabilities,
      ...updates,
    },
    updatedAt: new Date().toISOString(),
  });
}
