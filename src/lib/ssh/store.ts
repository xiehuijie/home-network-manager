import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import type {
  SshHostCreateInput,
  SshHostProxyConfig,
  SshHostPublic,
  SshHostRecord,
  SshHostTelemetry,
  SshHostUpdateInput,
} from "./types";

function getDataDir(): string {
  const custom = process.env.DATA_DIR?.trim();
  return custom ? resolve(custom) : resolve(process.cwd(), "data");
}

function getHostsFilePath(): string {
  return join(getDataDir(), "ssh-hosts.json");
}

export function toPublicHost(record: SshHostRecord): SshHostPublic {
  const { password, passphrase, ...rest } = record;
  return {
    ...rest,
    hasPassword: Boolean(password && password.length > 0),
    hasPrivateKey: Boolean(record.privateKey && record.privateKey.length > 0),
    hasPassphrase: Boolean(passphrase && passphrase.length > 0),
  };
}

function readAllHostRecords(): SshHostRecord[] {
  const filePath = getHostsFilePath();
  if (!existsSync(filePath)) {
    return [];
  }

  const raw = readFileSync(filePath, "utf8");
  const parsed = JSON.parse(raw) as unknown;
  return Array.isArray(parsed) ? (parsed as SshHostRecord[]) : [];
}

function writeAllHostRecords(records: SshHostRecord[]): void {
  const dir = getDataDir();
  mkdirSync(dir, { recursive: true });
  const filePath = getHostsFilePath();
  const tempPath = `${filePath}.tmp`;
  writeFileSync(tempPath, JSON.stringify(records, null, 2), "utf8");
  renameSync(tempPath, filePath);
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

export function createSshHost(input: SshHostCreateInput): SshHostPublic {
  const records = readAllHostRecords();
  const now = new Date().toISOString();

  const port =
    Number.isInteger(input.port) && (input.port ?? 22) > 0 && (input.port ?? 22) <= 65535
      ? (input.port ?? 22)
      : 22;

  const record: SshHostRecord = {
    id: randomUUID(),
    name: input.name.trim(),
    host: input.host.trim(),
    port,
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
  const nextPort =
    patch.port !== undefined &&
    Number.isInteger(patch.port) &&
    patch.port > 0 &&
    patch.port <= 65535
      ? patch.port
      : current.port;

  const updated: SshHostRecord = {
    ...current,
    name: patch.name !== undefined ? patch.name.trim() : current.name,
    host: patch.host !== undefined ? patch.host.trim() : current.host,
    port: nextPort,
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
            : current.passphrase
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

export function setSshHostTrustedFingerprint(
  id: string,
  fingerprint: string | undefined,
): SshHostPublic | null {
  return updateSshHost(id, {
    trustedFingerprint: fingerprint ?? "",
  });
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
