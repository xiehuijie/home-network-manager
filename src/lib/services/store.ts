import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { createJsonStore, getDataDir, type JsonStore } from "../storage/json-store";
import {
  fArray,
  fBoolean,
  fEnum,
  fNumber,
  fOptional,
  fRecord,
  fSane,
  fString,
  looseObject,
  object,
  withFallback,
  type Field,
} from "../storage/schema";
import type {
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
  return join(getDataDir(), "certs", certId);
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
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "fullchain.pem"), certPem, "utf8");
  writeFileSync(join(dir, "privkey.pem"), keyPem, "utf8");
}

export function deleteCertFiles(certId: string): void {
  const dir = getCertDir(certId);
  if (existsSync(dir)) {
    rmSync(dir, { recursive: true, force: true });
  }
}

const proxyServiceField: Field<ProxyServiceConfig> = looseObject({
  id: fString({ nonEmpty: true }),
  name: fString(),
  enabled: withFallback(fOptional(fBoolean()), () => true),
  domains: fArray(fString()),
  listenPort: withFallback(fOptional(fNumber({ int: true, min: 1, max: 65535 })), () => 80),
  upstreamScheme: withFallback(fOptional(fEnum(["http", "https"] as const)), () => "http" as const),
  upstreamHost: fString(),
  upstreamPort: fNumber({ int: true, min: 1, max: 65535 }),
  websocketSupport: withFallback(fOptional(fBoolean()), () => true),
  sslEnabled: withFallback(fOptional(fBoolean()), () => false),
  sslCertId: fOptional(fString()),
  forceHttps: withFallback(fOptional(fBoolean()), () => false),
  http2: withFallback(fOptional(fBoolean()), () => false),
  hsts: withFallback(fOptional(fBoolean()), () => false),
  clientMaxBodySize: fOptional(fString()),
  customNginxConfig: fOptional(fString()),
  createdAt: fString(),
  updatedAt: fString(),
});

const streamForwardField: Field<StreamForwardConfig> = looseObject({
  id: fString({ nonEmpty: true }),
  name: fString(),
  enabled: withFallback(fOptional(fBoolean()), () => true),
  listenPort: fNumber({ int: true, min: 1, max: 65535 }),
  protocol: withFallback(
    fOptional(fEnum(["tcp", "udp", "both"] as const)),
    () => "tcp" as const satisfies StreamProtocol,
  ),
  upstreamHost: fString(),
  upstreamPort: fNumber({ int: true, min: 1, max: 65535 }),
  proxyTimeout: fOptional(fString()),
  createdAt: fString(),
  updatedAt: fString(),
});

const dnsCredentialsField: Field<DnsProviderCredentials> = looseObject({
  provider: fEnum(["alidns", "dnspod", "cloudflare"] as const),
  accessKeyId: fOptional(fString()),
  accessKeySecret: fOptional(fString()),
  apiToken: fOptional(fString()),
});

const certificateRecordField: Field<SslCertificateRecord> = looseObject({
  id: fString({ nonEmpty: true }),
  name: fString(),
  domains: fArray(fString()),
  source: fEnum(["acme", "manual"] as const),
  email: fOptional(fString()),
  dnsProvider: fOptional(
    fEnum(["alidns", "dnspod", "cloudflare"] as const) as Field<DnsProviderId>,
  ),
  dnsCredentials: fOptional(dnsCredentialsField),
  status: withFallback(
    fOptional(fEnum(["valid", "pending", "issuing", "error"] as const)),
    () => "pending" as const,
  ),
  issuer: fOptional(fString()),
  notBefore: fOptional(fString()),
  notAfter: fOptional(fString()),
  lastIssuedAt: fOptional(fString()),
  lastError: fOptional(fString()),
  createdAt: fString(),
  updatedAt: fString(),
});

const deployResultField: Field<ServiceNodeDeployResult> = looseObject({
  hostId: fString(),
  hostName: fString(),
  ok: fBoolean(),
  deployedAt: fString(),
  log: withFallback(fOptional(fString()), () => ""),
  error: fOptional(fString()),
});

const logCollectField: Field<ServiceLogCollectSummary> = looseObject({
  collectedAt: fString(),
  insertedHttp: withFallback(fOptional(fNumber({ int: true, min: 0 })), () => 0),
  insertedStream: withFallback(fOptional(fNumber({ int: true, min: 0 })), () => 0),
  errors: withFallback(fSane(fArray(fString())), () => []),
});

const capabilityField: Field<NginxHostCapability> = looseObject({
  hostId: fString(),
  hostName: fString(),
  checkedAt: fString(),
  ok: fBoolean(),
  nginxInstalled: withFallback(fOptional(fBoolean()), () => false),
  nginxVersion: fOptional(fString()),
  versionOk: withFallback(fOptional(fBoolean()), () => false),
  hasSslModule: withFallback(fOptional(fBoolean()), () => false),
  hasHttp2Module: withFallback(fOptional(fBoolean()), () => false),
  hasStreamModule: withFallback(fOptional(fBoolean()), () => false),
  nginxConfExists: withFallback(fOptional(fBoolean()), () => false),
  confDIncluded: withFallback(fOptional(fBoolean()), () => false),
  configTestOk: withFallback(fOptional(fBoolean()), () => false),
  serviceActive: withFallback(fOptional(fBoolean()), () => false),
  warnings: withFallback(fSane(fArray(fString())), () => []),
  message: withFallback(fOptional(fString()), () => ""),
});

const workspaceField: Field<ServicesWorkspaceState> = object({
  version: withFallback(fOptional(fNumber({ int: true, min: 1 })), () => 1),
  targetHostIds: withFallback(fOptional(fArray(fString())), () => []),
  capabilities: withFallback(fOptional(fRecord(capabilityField)), () => ({})),
  proxies: withFallback(fOptional(fArray(proxyServiceField)), () => []),
  streams: withFallback(fOptional(fArray(streamForwardField)), () => []),
  certificates: withFallback(fOptional(fArray(certificateRecordField)), () => []),
  lastDeploy: fOptional(
    object({
      deployedAt: fString(),
      overallOk: fBoolean(),
      results: fArray(deployResultField),
    }),
  ),
  lastCollect: fOptional(logCollectField),
  updatedAt: fString(),
});

const workspaceStore: JsonStore<ServicesWorkspaceState> = createJsonStore(
  "services-gateway.json",
  workspaceField,
);

function createDefaultWorkspace(): ServicesWorkspaceState {
  return {
    version: 1,
    targetHostIds: [],
    capabilities: {},
    proxies: [],
    streams: [],
    certificates: [],
    updatedAt: new Date().toISOString(),
  };
}

export function readServicesWorkspace(): ServicesWorkspaceState {
  return workspaceStore.read() ?? createDefaultWorkspace();
}

export function toPublicCertificates(certs: SslCertificateRecord[]): SslCertificatePublic[] {
  return certs.map((c) => {
    const { dnsCredentials, ...rest } = c;
    return {
      ...rest,
      hasCertFiles: hasCertFiles(c.id),
      hasDnsCredentials: Boolean(
        dnsCredentials &&
        (dnsCredentials.apiToken || (dnsCredentials.accessKeyId && dnsCredentials.accessKeySecret)),
      ),
    };
  });
}

export function setTargetGatewayHosts(hostIds: string[]): Promise<ServicesWorkspaceState> {
  const uniqueIds = [...new Set(hostIds.map((id) => id.trim()).filter(Boolean))];
  return workspaceStore.mutate((current) => {
    const state = current ?? createDefaultWorkspace();
    return {
      ...state,
      version: state.version + 1,
      targetHostIds: uniqueIds,
      updatedAt: new Date().toISOString(),
    };
  });
}

export async function upsertProxyService(input: {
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
}): Promise<{ state: ServicesWorkspaceState; proxy: ProxyServiceConfig }> {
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
  let createdProxy: ProxyServiceConfig | null = null;
  const state = await workspaceStore.mutate((current) => {
    const workspace = current ?? createDefaultWorkspace();
    const existing = input.id ? workspace.proxies.find((p) => p.id === input.id) : undefined;
    const sslEnabled = input.sslEnabled ?? existing?.sslEnabled ?? false;
    const listenPort = Number(input.listenPort) || (sslEnabled ? 443 : 80);

    createdProxy = {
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
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    const nextProxies = existing
      ? workspace.proxies.map((p) => (p.id === existing.id ? createdProxy! : p))
      : [...workspace.proxies, createdProxy];

    return {
      ...workspace,
      version: workspace.version + 1,
      proxies: nextProxies,
      updatedAt: now,
    };
  });

  return { state, proxy: createdProxy! };
}

export function deleteProxyService(id: string): Promise<ServicesWorkspaceState> {
  return workspaceStore.mutate((current) => {
    const state = current ?? createDefaultWorkspace();
    return {
      ...state,
      version: state.version + 1,
      proxies: state.proxies.filter((p) => p.id !== id),
      updatedAt: new Date().toISOString(),
    };
  });
}

export async function upsertStreamForward(input: {
  id?: string;
  name: string;
  enabled?: boolean;
  listenPort: number;
  protocol?: StreamProtocol;
  upstreamHost: string;
  upstreamPort: number;
  proxyTimeout?: string;
}): Promise<{ state: ServicesWorkspaceState; stream: StreamForwardConfig }> {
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
  let createdStream: StreamForwardConfig | null = null;
  const state = await workspaceStore.mutate((current) => {
    const workspace = current ?? createDefaultWorkspace();
    const existing = input.id ? workspace.streams.find((s) => s.id === input.id) : undefined;
    createdStream = {
      id: existing?.id ?? randomUUID(),
      name,
      enabled: input.enabled ?? existing?.enabled ?? true,
      listenPort,
      protocol: input.protocol ?? existing?.protocol ?? "tcp",
      upstreamHost,
      upstreamPort,
      proxyTimeout: input.proxyTimeout?.trim() || existing?.proxyTimeout || "300s",
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    const nextStreams = existing
      ? workspace.streams.map((s) => (s.id === existing.id ? createdStream! : s))
      : [...workspace.streams, createdStream];

    return {
      ...workspace,
      version: workspace.version + 1,
      streams: nextStreams,
      updatedAt: now,
    };
  });

  return { state, stream: createdStream! };
}

export function deleteStreamForward(id: string): Promise<ServicesWorkspaceState> {
  return workspaceStore.mutate((current) => {
    const state = current ?? createDefaultWorkspace();
    return {
      ...state,
      version: state.version + 1,
      streams: state.streams.filter((s) => s.id !== id),
      updatedAt: new Date().toISOString(),
    };
  });
}

export async function upsertCertificateRecord(input: {
  id?: string;
  name: string;
  domains: string[];
  source: "acme" | "manual";
  email?: string;
  dnsProvider?: DnsProviderId;
  dnsCredentials?: DnsProviderCredentials;
  certPem?: string;
  keyPem?: string;
  status?: SslCertificateRecord["status"];
  issuer?: string;
  notBefore?: string;
  notAfter?: string;
  lastIssuedAt?: string;
  lastError?: string;
}): Promise<{ state: ServicesWorkspaceState; cert: SslCertificateRecord }> {
  const name = input.name.trim();
  const domains = input.domains.map((d) => d.trim()).filter(Boolean);
  if (!name) throw new Error("请输入证书名称。");
  if (domains.length === 0) throw new Error("请至少填写一个证书域名。");

  const now = new Date().toISOString();
  let createdCert: SslCertificateRecord | null = null;
  const state = await workspaceStore.mutate((current) => {
    const workspace = current ?? createDefaultWorkspace();
    const existing = input.id ? workspace.certificates.find((c) => c.id === input.id) : undefined;
    const id = existing?.id ?? randomUUID();

    if (input.certPem && input.keyPem) {
      writeCertFiles(id, input.certPem, input.keyPem);
    }

    createdCert = {
      id,
      name,
      domains,
      source: input.source,
      email: input.email?.trim() || existing?.email,
      dnsProvider: input.dnsProvider ?? existing?.dnsProvider,
      dnsCredentials: input.dnsCredentials ?? existing?.dnsCredentials,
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
      ? workspace.certificates.map((c) => (c.id === existing.id ? createdCert! : c))
      : [...workspace.certificates, createdCert];

    return {
      ...workspace,
      version: workspace.version + 1,
      certificates: nextCerts,
      updatedAt: now,
    };
  });

  return { state, cert: createdCert! };
}

export function deleteCertificateRecord(id: string): Promise<ServicesWorkspaceState> {
  deleteCertFiles(id);
  return workspaceStore.mutate((current) => {
    const state = current ?? createDefaultWorkspace();
    return {
      ...state,
      version: state.version + 1,
      certificates: state.certificates.filter((c) => c.id !== id),
      proxies: state.proxies.map((p) =>
        p.sslCertId === id ? { ...p, sslEnabled: false, sslCertId: undefined } : p,
      ),
      updatedAt: new Date().toISOString(),
    };
  });
}

export function saveServiceDeployResults(
  results: ServiceNodeDeployResult[],
): Promise<ServicesWorkspaceState> {
  return workspaceStore.mutate((current) => {
    const state = current ?? createDefaultWorkspace();
    return {
      ...state,
      lastDeploy: {
        deployedAt: new Date().toISOString(),
        overallOk: results.length > 0 && results.every((r) => r.ok),
        results,
      },
      updatedAt: new Date().toISOString(),
    };
  });
}

export function saveLogCollectSummary(
  summary: ServiceLogCollectSummary,
): Promise<ServicesWorkspaceState> {
  return workspaceStore.mutate((current) => {
    const state = current ?? createDefaultWorkspace();
    return {
      ...state,
      lastCollect: summary,
      updatedAt: new Date().toISOString(),
    };
  });
}

export function saveNginxNodeCapabilities(
  updates: Record<string, NginxHostCapability>,
): Promise<ServicesWorkspaceState> {
  return workspaceStore.mutate((current) => {
    const state = current ?? createDefaultWorkspace();
    return {
      ...state,
      capabilities: {
        ...state.capabilities,
        ...updates,
      },
      updatedAt: new Date().toISOString(),
    };
  });
}
