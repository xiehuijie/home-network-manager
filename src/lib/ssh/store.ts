import { randomUUID } from "node:crypto";

import { JsonFileStore } from "../storage/json-store";
import { DATA_FILES } from "../storage/registry";

import { migrateLegacyEndpoint, normalizeSshEndpoints, suggestEndpointScope } from "./endpoints";
import type {
  SshHostCreateInput,
  SshHostEndpoint,
  SshHostProxyConfig,
  SshHostPublic,
  SshHostRecord,
  SshHostTelemetry,
  SshHostUpdateInput,
} from "./types";

const sshHostsStore = new JsonFileStore<SshHostRecord[]>({
  filename: DATA_FILES.sshHosts,
  createDefault: () => [],
  mode: 0o600,
  normalize: (raw) => (Array.isArray(raw) ? raw.map(normalizeStoredHost) : []),
});

type LegacyHostRecord = Partial<SshHostRecord> & {
  host?: unknown;
  port?: unknown;
};

function normalizeStoredEndpoint(raw: unknown): SshHostEndpoint | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Partial<SshHostEndpoint>;
  const host = typeof value.host === "string" ? value.host.trim() : "";
  if (!host) return null;
  const port =
    typeof value.port === "number" &&
    Number.isInteger(value.port) &&
    value.port > 0 &&
    value.port <= 65535
      ? value.port
      : 22;
  return {
    id: typeof value.id === "string" && value.id ? value.id : randomUUID(),
    label: typeof value.label === "string" && value.label.trim() ? value.label.trim() : host,
    host,
    port,
    scope:
      value.scope === "lan" || value.scope === "public" ? value.scope : suggestEndpointScope(host),
    enabled: value.enabled !== false,
    ...(typeof value.lastConnectedAt === "string"
      ? { lastConnectedAt: value.lastConnectedAt }
      : {}),
  };
}

/** 读入时统一成端点模型；旧字段不再参与运行，也不需要用户先手改数据。 */
function normalizeStoredHost(raw: unknown): SshHostRecord {
  const source = (raw ?? {}) as LegacyHostRecord;
  const { host: legacyHost, port: legacyPort, ...record } = source;
  const storedEndpoints = Array.isArray(source.endpoints)
    ? source.endpoints
        .map(normalizeStoredEndpoint)
        .filter((item): item is SshHostEndpoint => Boolean(item))
    : [];
  const endpoints =
    storedEndpoints.length > 0
      ? storedEndpoints
      : [
          migrateLegacyEndpoint(
            String(source.id ?? "host"),
            typeof legacyHost === "string" ? legacyHost : "",
            typeof legacyPort === "number" ? legacyPort : 22,
            typeof source.lastConnectedAt === "string" ? source.lastConnectedAt : undefined,
          ),
        ];
  return { ...(record as Omit<SshHostRecord, "endpoints">), endpoints };
}

export function toPublicHost(record: SshHostRecord): SshHostPublic {
  const primary = record.endpoints.find((endpoint) => endpoint.enabled) ?? record.endpoints[0];
  return {
    ...record,
    host: primary?.host ?? "",
    port: primary?.port ?? 22,
    hasPassword: Boolean(record.password && record.password.length > 0),
    hasPrivateKey: Boolean(record.privateKey && record.privateKey.length > 0),
    hasPassphrase: Boolean(record.passphrase && record.passphrase.length > 0),
  };
}

function readAllHostRecords(): SshHostRecord[] {
  return sshHostsStore.read();
}

function writeAllHostRecords(records: SshHostRecord[]): void {
  sshHostsStore.write(records);
}

export function listSshHostRecords(): SshHostRecord[] {
  return readAllHostRecords();
}

export function listSshHosts(): SshHostPublic[] {
  return readAllHostRecords().map(toPublicHost);
}

export function getSshHostRecord(id: string): SshHostRecord | null {
  const records = readAllHostRecords();
  return records.find((item) => item.id === id) ?? null;
}

export function getSshHostPublic(id: string): SshHostPublic | null {
  const record = getSshHostRecord(id);
  return record ? toPublicHost(record) : null;
}

function normalizeTags(tags: string[] | undefined): string[] {
  if (!Array.isArray(tags)) {
    return [];
  }
  return Array.from(
    new Set(
      tags
        .map((t) => t.trim())
        .filter((t) => t.length > 0)
        .slice(0, 12),
    ),
  );
}

export function normalizeFingerprint(fp: string | undefined): string | undefined {
  const trimmed = fp?.trim();
  if (!trimmed) {
    return undefined;
  }
  return trimmed;
}

const ALLOWED_PROXY_PROTOCOLS = new Set(["http:", "https:", "socks5:", "socks5h:"]);

export function normalizeHostProxy(
  input: SshHostProxyConfig | null | undefined,
): SshHostProxyConfig | undefined {
  if (!input) {
    return undefined;
  }

  const enabled = Boolean(input.enabled);
  const rawUrl = typeof input.url === "string" ? input.url.replace(/[\r\n\0]/g, "").trim() : "";
  const rawNoProxy =
    typeof input.noProxy === "string" ? input.noProxy.replace(/[\r\n\0]/g, "").trim() : "";

  if (!enabled && !rawUrl && !rawNoProxy) {
    return undefined;
  }

  if (enabled) {
    if (!rawUrl) {
      throw new Error("启用主机代理时必须填写代理地址（例如 http://192.168.10.10:7890）。");
    }
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new Error("主机代理地址格式无效，请输入完整的代理 URL（如 http://host:port）。");
    }
    if (!ALLOWED_PROXY_PROTOCOLS.has(parsed.protocol)) {
      throw new Error("主机代理仅支持 http://、https://、socks5:// 或 socks5h:// 协议。");
    }
  } else if (rawUrl) {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new Error("主机代理地址格式无效，请输入完整的代理 URL（如 http://host:port）。");
    }
    if (!ALLOWED_PROXY_PROTOCOLS.has(parsed.protocol)) {
      throw new Error("主机代理仅支持 http://、https://、socks5:// 或 socks5h:// 协议。");
    }
  }

  return {
    enabled,
    url: rawUrl,
    ...(rawNoProxy ? { noProxy: rawNoProxy } : {}),
  };
}

function endpointsFromInput(
  input: SshHostCreateInput,
  existing: SshHostEndpoint[] = [],
): SshHostEndpoint[] {
  if (Array.isArray(input.endpoints) && input.endpoints.length > 0) {
    return normalizeSshEndpoints(input.endpoints, existing);
  }
  if (typeof input.host === "string" && input.host.trim()) {
    return normalizeSshEndpoints([{ host: input.host, port: input.port }], existing);
  }
  if (existing.length > 0) {
    return normalizeSshEndpoints(existing, existing);
  }
  throw new Error("至少需要配置一个 SSH 连接入口。");
}

export function createSshHost(input: SshHostCreateInput): SshHostPublic {
  const records = readAllHostRecords();
  const now = new Date().toISOString();

  const record: SshHostRecord = {
    id: randomUUID(),
    name: input.name.trim(),
    endpoints: endpointsFromInput(input),
    username: input.username.trim(),
    authType: input.authType,
    password: input.authType === "password" ? input.password : undefined,
    privateKey: input.authType === "privateKey" ? input.privateKey : undefined,
    passphrase: input.authType === "privateKey" ? input.passphrase : undefined,
    trustedFingerprint: normalizeFingerprint(input.trustedFingerprint),
    fingerprintPolicy: input.fingerprintPolicy ?? "strict",
    tags: normalizeTags(input.tags),
    description: input.description?.trim() || undefined,
    proxy: normalizeHostProxy(input.proxy),
    createdAt: now,
    updatedAt: now,
  };

  records.unshift(record);
  writeAllHostRecords(records);
  return toPublicHost(record);
}

export function updateSshHost(id: string, patch: SshHostUpdateInput): SshHostPublic | null {
  const records = readAllHostRecords();
  const index = records.findIndex((item) => item.id === id);
  if (index === -1) {
    return null;
  }

  const current = records[index];
  const nextAuthType = patch.authType ?? current.authType;
  let nextEndpoints: SshHostEndpoint[];
  if (patch.endpoints !== undefined) {
    nextEndpoints = normalizeSshEndpoints(patch.endpoints, current.endpoints);
  } else if (patch.host !== undefined || patch.port !== undefined) {
    // 旧客户端只能看到一个地址，因此只修改原默认入口，其他入口保持不变。
    const defaultEndpoint = current.endpoints[0];
    if (!defaultEndpoint) throw new Error("至少需要配置一个 SSH 连接入口。");
    nextEndpoints = normalizeSshEndpoints(
      [
        {
          ...defaultEndpoint,
          host: patch.host !== undefined ? patch.host : defaultEndpoint.host,
          port: patch.port !== undefined ? patch.port : defaultEndpoint.port,
        },
        ...current.endpoints.slice(1),
      ],
      current.endpoints,
    );
  } else {
    nextEndpoints = current.endpoints;
  }

  const updated: SshHostRecord = {
    ...current,
    name: patch.name !== undefined ? patch.name.trim() : current.name,
    endpoints: nextEndpoints,
    username: patch.username !== undefined ? patch.username.trim() : current.username,
    authType: nextAuthType,
    password:
      nextAuthType === "password"
        ? patch.password && patch.password.length > 0
          ? patch.password
          : current.password
        : undefined,
    privateKey:
      nextAuthType === "privateKey"
        ? patch.privateKey && patch.privateKey.length > 0
          ? patch.privateKey
          : current.privateKey
        : undefined,
    passphrase:
      nextAuthType === "privateKey"
        ? patch.passphrase !== undefined
          ? patch.passphrase.length > 0
            ? patch.passphrase
            : undefined
          : current.passphrase
        : undefined,
    trustedFingerprint:
      patch.trustedFingerprint !== undefined
        ? normalizeFingerprint(patch.trustedFingerprint)
        : current.trustedFingerprint,
    fingerprintPolicy: patch.fingerprintPolicy ?? current.fingerprintPolicy,
    tags: patch.tags !== undefined ? normalizeTags(patch.tags) : current.tags,
    description:
      patch.description !== undefined ? patch.description.trim() || undefined : current.description,
    proxy: patch.proxy !== undefined ? normalizeHostProxy(patch.proxy) : current.proxy,
    updatedAt: new Date().toISOString(),
  };

  records[index] = updated;
  writeAllHostRecords(records);
  return toPublicHost(updated);
}

/** 只改指定入口的地址，不触碰同一主机的其他连接方式。 */
export function updateSshHostEndpointAddress(
  id: string,
  endpointId: string,
  host: string,
  port: number,
): SshHostPublic | null {
  const current = getSshHostRecord(id);
  if (!current || !current.endpoints.some((endpoint) => endpoint.id === endpointId)) return null;
  const endpoints = current.endpoints.map((endpoint) =>
    endpoint.id === endpointId ? { ...endpoint, host, port } : endpoint,
  );
  return updateSshHost(id, { endpoints });
}

export function setSshHostTrustedFingerprint(
  id: string,
  fingerprint: string | undefined,
): SshHostPublic | null {
  return updateSshHost(id, {
    trustedFingerprint: fingerprint ?? "",
  });
}

/**
 * TOFU 首次连通后提升为严格校验：没有可信指纹时写入本次指纹，已有指纹时只允许相同值。
 * 返回当前生效的指纹；并发写入的不同指纹不能被覆盖。
 */
export function promoteSshHostTofuAfterConnect(
  id: string,
  fingerprint: string,
): string | undefined {
  const records = readAllHostRecords();
  const index = records.findIndex((item) => item.id === id);
  if (index === -1) return undefined;
  const current = records[index];
  const existing = current.trustedFingerprint;
  if (existing && existing !== fingerprint) return existing;
  records[index] = {
    ...current,
    trustedFingerprint: existing ?? fingerprint,
    fingerprintPolicy: "strict",
    updatedAt: new Date().toISOString(),
  };
  writeAllHostRecords(records);
  return existing ?? fingerprint;
}

export function markSshHostEndpointConnected(
  id: string,
  endpointId: string,
  at = new Date().toISOString(),
): void {
  const records = readAllHostRecords();
  const index = records.findIndex((item) => item.id === id);
  if (index === -1) return;
  const current = records[index];
  if (!current.endpoints.some((endpoint) => endpoint.id === endpointId)) return;
  records[index] = {
    ...current,
    lastConnectedAt: at,
    endpoints: current.endpoints.map((endpoint) =>
      endpoint.id === endpointId ? { ...endpoint, lastConnectedAt: at } : endpoint,
    ),
  };
  writeAllHostRecords(records);
}

export function touchSshHostConnectedAt(id: string): void {
  const records = readAllHostRecords();
  const index = records.findIndex((item) => item.id === id);
  if (index === -1) {
    return;
  }
  records[index] = {
    ...records[index],
    lastConnectedAt: new Date().toISOString(),
  };
  writeAllHostRecords(records);
}

export function saveSshHostTelemetry(id: string, telemetry: SshHostTelemetry): void {
  const records = readAllHostRecords();
  const index = records.findIndex((item) => item.id === id);
  if (index === -1) {
    return;
  }
  records[index] = {
    ...records[index],
    lastTelemetry: telemetry,
    lastConnectedAt: telemetry.collectedAt,
  };
  writeAllHostRecords(records);
}

export function deleteSshHost(id: string): boolean {
  const records = readAllHostRecords();
  const next = records.filter((item) => item.id !== id);
  if (next.length === records.length) {
    return false;
  }
  writeAllHostRecords(next);
  return true;
}
