import { isIP } from "node:net";

import { normalizeInitialPath } from "../preview/proxy-session";
import { JsonFileStore } from "../storage/json-store";
import { DATA_FILES } from "../storage/registry";
import type { LanProxyState, LanServiceRecord, LanServiceSource } from "./types";

const LAN_SERVICE_HOST_FORBIDDEN = /[\s/\\@?#\0]/;
/** 空白、`#` 与控制字符会污染 :3001 用 pathname + search 拼出的 Location 响应头 */
function hasForbiddenEntryChar(value: string): boolean {
  if (/[#\s]/.test(value)) return true;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

const SOURCES: LanServiceSource[] = ["auto", "manual"];

/** 与 `normalizeEndpointHost` 同规则但不抛异常，供读取归一化使用。 */
export function isLanServiceHost(value: string): boolean {
  const host = value.replace(/^\[|\]$/g, "").trim();
  if (!host) return false;
  if (LAN_SERVICE_HOST_FORBIDDEN.test(host)) return false;
  if (host.includes(":") && isIP(host) === 0) return false;
  return true;
}

/**
 * 归一化查询参数：剥掉前导 `?`，原样保留其余内容（不做二次 URL 编码），
 * 含 `#`、空白或 CR/LF 时视为非法并丢弃。
 */
export function normalizeLanServiceQuery(raw?: string): string | undefined {
  const trimmed = (raw ?? "").replace(/^\?+/, "").trim();
  if (!trimmed) return undefined;
  if (hasForbiddenEntryChar(trimmed)) return undefined;
  return trimmed.slice(0, 512);
}

function isoString(raw: unknown, fallback: string): string {
  return typeof raw === "string" && raw.trim() ? raw : fallback;
}

/**
 * 逐字段白名单归一化，并顺带完成旧结构迁移。
 * `JsonFileStore` 在读取时调用本函数，因此绝不抛异常：
 * 无法回退的硬字段（标识、端口、内网地址、入口路径）非法时整条丢弃。
 */
export function normalizeLanServiceRecord(raw: unknown): LanServiceRecord | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;

  const id = typeof value.id === "string" ? value.id.trim() : "";
  if (!id) return null;

  const name = typeof value.name === "string" ? value.name.trim().slice(0, 80) : "";
  if (!name) return null;

  const port = Math.trunc(Number(value.port));
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;

  const hostId = typeof value.hostId === "string" && value.hostId.trim() ? value.hostId.trim() : "";
  // 旧记录把地址放在 customHost，并用 upstreamHostPolicy 表达 loopback/endpoint；
  // 这两种策略在新模型里统一表现为「地址留空 → 跟随主机端点」。
  const legacyHost = typeof value.customHost === "string" ? value.customHost : "";
  const rawHost = (typeof value.host === "string" && value.host.trim() ? value.host : legacyHost)
    .replace(/^\[|\]$/g, "")
    .trim();
  if (rawHost && !isLanServiceHost(rawHost)) return null;
  if (!rawHost && !hostId) return null;

  const source = SOURCES.includes(value.source as LanServiceSource)
    ? (value.source as LanServiceSource)
    : "manual";
  const originKey =
    typeof value.originKey === "string" && value.originKey.trim()
      ? value.originKey.trim().slice(0, 200)
      : undefined;

  const rawInitialPath =
    typeof value.initialPath === "string" ? value.initialPath.slice(0, 300) : "";
  // 入口路径会原样进入 :3001 的 Location 响应头，含 `#` 或控制字符时与其他硬字段一样整条丢弃
  if (hasForbiddenEntryChar(rawInitialPath.trim())) return null;

  const now = new Date().toISOString();
  const query = normalizeLanServiceQuery(typeof value.query === "string" ? value.query : undefined);

  return {
    id,
    name,
    description:
      typeof value.description === "string" && value.description.trim()
        ? value.description.trim().slice(0, 200)
        : undefined,
    source,
    originKey: source === "auto" ? originKey : undefined,
    customized: value.customized === true,
    hostId: hostId || undefined,
    host: rawHost || undefined,
    port,
    scheme: value.scheme === "https" ? "https" : "http",
    initialPath: normalizeInitialPath(rawInitialPath),
    query,
    proxyEnabled: value.proxyEnabled !== false,
    createdAt: isoString(value.createdAt, now),
    updatedAt: isoString(value.updatedAt, now),
    lastSeenAt:
      typeof value.lastSeenAt === "string" && value.lastSeenAt ? value.lastSeenAt : undefined,
  };
}

function createDefaultState(): LanProxyState {
  return { version: 1, services: [], updatedAt: new Date().toISOString() };
}

const lanProxyStore = new JsonFileStore<LanProxyState>({
  filename: DATA_FILES.lanProxy,
  createDefault: createDefaultState,
  normalize: (raw) => {
    const parsed = (raw && typeof raw === "object" ? raw : {}) as Partial<LanProxyState>;
    const seen = new Set<string>();
    const seenOrigins = new Set<string>();
    const services: LanServiceRecord[] = [];
    for (const item of Array.isArray(parsed.services) ? parsed.services : []) {
      const record = normalizeLanServiceRecord(item);
      if (!record || seen.has(record.id)) continue;
      // 同一自动注册键只保留第一条，避免历史脏数据造成解析歧义
      if (record.originKey) {
        if (seenOrigins.has(record.originKey)) continue;
        seenOrigins.add(record.originKey);
      }
      seen.add(record.id);
      services.push(record);
    }
    return {
      version: 1,
      services,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
    };
  },
});

export function readLanProxyState(): LanProxyState {
  return lanProxyStore.read();
}

/**
 * 注册表写入统一同步完成：Node 单线程下同步的读-改-写不会交错，
 * 因此自动注册可以安全地挂在 `saveHostState` 这类同步收口点上。
 */
export function writeLanProxyState(state: LanProxyState): void {
  lanProxyStore.write({ ...state, version: 1, updatedAt: new Date().toISOString() });
}
