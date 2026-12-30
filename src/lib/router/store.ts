import { randomUUID } from "node:crypto";

import { JsonFileStore } from "../storage/json-store";
import { DATA_FILES } from "../storage/registry";
import type {
  RouterCreateInput,
  RouterRecord,
  RouterPublic,
  RouterStatus,
  RouterUpdateInput,
} from "./types";

function normalizeTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  return Array.from(
    new Set(
      tags
        .map((tag) => (typeof tag === "string" ? tag.trim() : ""))
        .filter((tag) => tag.length > 0),
    ),
  ).slice(0, 12);
}

function normalizeBaseUrl(raw: unknown): string {
  const url = typeof raw === "string" ? raw.replace(/[\r\n\0]/g, "").trim() : "";
  return url.replace(/\/+$/, "");
}

function isValidBaseUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/** 读入时按声明字段重建 RouterStatus（system/traffic 作为遥测缓存整体保留，镜像 SSH lastTelemetry）。 */
function normalizeStoredStatus(raw: unknown): RouterStatus | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const value = raw as Partial<RouterStatus>;
  const status: RouterStatus = {
    routerId: typeof value.routerId === "string" ? value.routerId : "",
    status:
      value.status === "online" || value.status === "offline" || value.status === "connecting"
        ? value.status
        : "offline",
  };
  if (typeof value.lastCheckedAt === "string") status.lastCheckedAt = value.lastCheckedAt;
  if (typeof value.error === "string") status.error = value.error;
  if (typeof value.errorCode === "string") status.errorCode = value.errorCode;
  if (value.system && typeof value.system === "object") status.system = value.system;
  if (typeof value.wanIp === "string") status.wanIp = value.wanIp;
  if (typeof value.uptimeSeconds === "number") status.uptimeSeconds = value.uptimeSeconds;
  if (typeof value.onlineClientCount === "number")
    status.onlineClientCount = value.onlineClientCount;
  if (value.traffic && typeof value.traffic === "object") status.traffic = value.traffic;
  if (typeof value.collectedAt === "string") status.collectedAt = value.collectedAt;
  return status;
}

/** 字段白名单：只重建声明字段，未声明字段静默丢弃（与 SSH 存储层一致）。 */
function normalizeStoredRouter(raw: unknown): RouterRecord {
  const value = (raw ?? {}) as Partial<RouterRecord>;
  const lastStatus = normalizeStoredStatus(value.lastStatus);
  const now = new Date().toISOString();
  return {
    id: typeof value.id === "string" && value.id ? value.id : randomUUID(),
    name: typeof value.name === "string" && value.name.trim() ? value.name.trim() : "未命名路由器",
    vendor: "ikuai",
    baseUrl: normalizeBaseUrl(value.baseUrl),
    username: typeof value.username === "string" ? value.username.trim() : "",
    password: typeof value.password === "string" ? value.password : "",
    tags: normalizeTags(value.tags),
    ...(typeof value.description === "string" && value.description.trim()
      ? { description: value.description.trim() }
      : {}),
    createdAt: typeof value.createdAt === "string" ? value.createdAt : now,
    updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : now,
    ...(typeof value.lastConnectedAt === "string"
      ? { lastConnectedAt: value.lastConnectedAt }
      : {}),
    ...(lastStatus ? { lastStatus } : {}),
  };
}

const routerStore = new JsonFileStore<RouterRecord[]>({
  filename: DATA_FILES.routers,
  createDefault: () => [],
  mode: 0o600,
  normalize: (raw) => (Array.isArray(raw) ? raw.map(normalizeStoredRouter) : []),
});

function readAll(): RouterRecord[] {
  return routerStore.read();
}

function writeAll(records: RouterRecord[]): void {
  routerStore.write(records);
}

export function toPublicRouter(record: RouterRecord): RouterPublic {
  return record;
}

export function listRouterRecords(): RouterRecord[] {
  return readAll();
}

export function listRouters(): RouterPublic[] {
  return readAll().map(toPublicRouter);
}

export function getRouterRecord(id: string): RouterRecord | null {
  return readAll().find((record) => record.id === id) ?? null;
}

export function getRouterPublic(id: string): RouterPublic | null {
  const record = getRouterRecord(id);
  return record ? toPublicRouter(record) : null;
}

export function createRouter(input: RouterCreateInput): RouterPublic {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const baseUrl = normalizeBaseUrl(input.baseUrl);
  const username = typeof input.username === "string" ? input.username.trim() : "";
  const password = typeof input.password === "string" ? input.password : "";
  if (!name) throw new Error("路由器名称为必填项。");
  if (!isValidBaseUrl(baseUrl)) {
    throw new Error("管理地址格式无效，请输入完整的 http:// 或 https:// 地址。");
  }
  if (!username) throw new Error("登录用户名为必填项。");
  if (!password) throw new Error("登录密码为必填项。");

  const records = readAll();
  const now = new Date().toISOString();
  const record: RouterRecord = {
    id: randomUUID(),
    name,
    vendor: "ikuai",
    baseUrl,
    username,
    password,
    tags: normalizeTags(input.tags),
    ...(input.description?.trim() ? { description: input.description.trim() } : {}),
    createdAt: now,
    updatedAt: now,
  };
  records.unshift(record);
  writeAll(records);
  return toPublicRouter(record);
}

export function updateRouter(id: string, patch: RouterUpdateInput): RouterPublic | null {
  const records = readAll();
  const index = records.findIndex((record) => record.id === id);
  if (index === -1) return null;
  const current = records[index];

  const nextBaseUrl =
    patch.baseUrl !== undefined ? normalizeBaseUrl(patch.baseUrl) : current.baseUrl;
  const nextUsername =
    patch.username !== undefined && patch.username.trim()
      ? patch.username.trim()
      : current.username;
  // 密码留空表示保持原值不变（与 SSH 主机密码留空不覆盖一致）
  const nextPassword =
    patch.password !== undefined && patch.password ? patch.password : current.password;

  if (patch.baseUrl !== undefined && !isValidBaseUrl(nextBaseUrl)) {
    throw new Error("管理地址格式无效，请输入完整的 http:// 或 https:// 地址。");
  }
  if (!nextUsername) throw new Error("登录用户名为必填项。");

  const updated: RouterRecord = {
    ...current,
    name: patch.name !== undefined ? patch.name.trim() || current.name : current.name,
    baseUrl: nextBaseUrl,
    username: nextUsername,
    password: nextPassword,
    tags: patch.tags !== undefined ? normalizeTags(patch.tags) : current.tags,
    description:
      patch.description !== undefined ? patch.description.trim() || undefined : current.description,
    updatedAt: new Date().toISOString(),
  };

  records[index] = updated;
  writeAll(records);
  return toPublicRouter(updated);
}

export function saveRouterStatus(id: string, status: RouterStatus): void {
  const records = readAll();
  const index = records.findIndex((record) => record.id === id);
  if (index === -1) return;
  const current = records[index];
  const connectedAt = status.collectedAt ?? status.lastCheckedAt;
  records[index] = {
    ...current,
    lastStatus: status,
    ...(status.status === "online" && connectedAt ? { lastConnectedAt: connectedAt } : {}),
  };
  writeAll(records);
}

export function deleteRouter(id: string): boolean {
  const records = readAll();
  const next = records.filter((record) => record.id !== id);
  if (next.length === records.length) return false;
  writeAll(next);
  return true;
}
