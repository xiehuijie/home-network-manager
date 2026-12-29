/**
 * iKuai 路由器 REST API 客户端（`/api/v4.0` + `Authorization: Bearer <token>`）。
 *
 * 实现严格对齐参考实现 ikuaios/ikuai-cli 的 Go 源码（internal/api/client.go 等）：
 * - 自签证书：使用 node:https 且 `rejectUnauthorized:false`；
 * - 响应信封 `{ code, message, data, results, rowid }`，成功判定 HTTP<400 且 code∈{0,20000}；
 * - 部分固件输出裸 `nil`，需字符串感知地改写为 `null` 再解析；
 * - 写请求体为扁平 JSON，整数字段（prio 等）转 number，`enabled` 为 "yes"/"no"。
 *
 * 注意：`/monitoring/system` 等监控端点真机字段未完全验证，映射一律容错并保留 raw。
 */

import http from "node:http";
import https from "node:https";

import type {
  AclRule,
  DhcpStaticBinding,
  DhcpStaticBindingInput,
  IkuaiListResult,
  InterfaceStatus,
  OnlineClient,
  RouterSystemInfo,
  StaticRoute,
  StaticRouteInput,
} from "./types";

const API_BASE = "/api/v4.0";
const DEFAULT_TIMEOUT_MS = 15_000;
const SUCCESS_CODES = new Set([0, 20000]);

export type IkuaiTarget = {
  baseUrl: string;
  token: string;
};

const ERROR_HINTS: Record<number, string> = {
  3001: "请求参数有误，请检查必填项。",
  3007: "API Token 无效或已过期，请在路由器后台「高级设置 → 系统设置 → API Token」重新生成。",
  1008: "会话已过期，请重试或重新生成 Token。",
};

export class IkuaiApiError extends Error {
  code?: number;
  hint?: string;
  details?: Array<{ field?: string; type?: string; msg?: string }>;
  constructor(
    message: string,
    options?: { code?: number; hint?: string; details?: IkuaiApiError["details"] },
  ) {
    super(message);
    this.name = "IkuaiApiError";
    this.code = options?.code;
    this.hint = options?.hint;
    this.details = options?.details;
  }
}

/** 字符串感知地把值位置的裸 `nil` 改写为 `null`（规避部分固件输出的非法 JSON）。 */
export function sanitizeNil(text: string): string {
  const out: string[] = [];
  let inString = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (c === "\\" && inString && i + 1 < text.length) {
      out.push(c, text[i + 1]);
      i += 1;
      continue;
    }
    if (c === '"') {
      inString = !inString;
      out.push(c);
      continue;
    }
    if (inString) {
      out.push(c);
      continue;
    }
    if (c === "n" && text[i + 1] === "i" && text[i + 2] === "l") {
      const next = text[i + 3];
      const isWordChar = next !== undefined && /[A-Za-z0-9_]/.test(next);
      if (!isWordChar) {
        out.push("null");
        i += 2;
        continue;
      }
    }
    out.push(c);
  }
  return out.join("");
}

export type Envelope = {
  code?: unknown;
  message?: unknown;
  data?: unknown;
  results?: unknown;
  rowid?: unknown;
  details?: unknown;
};

type RequestOptions = {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  query?: Record<string, string | number | undefined>;
  body?: unknown;
  timeoutMs?: number;
};

function buildUrl(target: IkuaiTarget, path: string, query?: RequestOptions["query"]): URL {
  const base = target.baseUrl.replace(/\/+$/, "");
  const url = new URL(base + API_BASE + path);
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined) continue;
      url.searchParams.set(key, String(value));
    }
  }
  return url;
}

function rawRequest(
  target: IkuaiTarget,
  opts: RequestOptions,
): Promise<{ status: number; envelope: Envelope }> {
  return new Promise((resolve, reject) => {
    let url: URL;
    try {
      url = buildUrl(target, opts.path, opts.query);
    } catch {
      reject(new IkuaiApiError("路由器管理地址无效。"));
      return;
    }
    const isHttps = url.protocol === "https:";
    if (!isHttps && url.protocol !== "http:") {
      reject(new IkuaiApiError("仅支持 http:// 或 https:// 管理地址。"));
      return;
    }
    if (!target.token) {
      reject(new IkuaiApiError("缺少 API Token。"));
      return;
    }

    const hasBody = opts.method !== "GET";
    const payload = hasBody ? JSON.stringify(opts.body ?? {}) : undefined;
    const headers: Record<string, string> = {
      Accept: "application/json",
      "Content-Type": "application/json",
      Authorization: `Bearer ${target.token}`,
    };
    if (payload !== undefined) {
      headers["Content-Length"] = String(Buffer.byteLength(payload, "utf8"));
    }

    const transport = isHttps ? https : (http as unknown as typeof https);
    const req = transport.request(
      url,
      {
        method: opts.method,
        headers,
        timeout: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        ...(isHttps ? { rejectUnauthorized: false } : {}),
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8").trim();
          const status = res.statusCode ?? 0;
          let envelope: Envelope | null = null;
          if (text) {
            try {
              envelope = JSON.parse(text) as Envelope;
            } catch {
              try {
                envelope = JSON.parse(sanitizeNil(text)) as Envelope;
              } catch {
                envelope = null;
              }
            }
          }
          if (!envelope || typeof envelope !== "object") {
            reject(
              new IkuaiApiError(
                status >= 400
                  ? `路由器返回错误 (HTTP ${status})。`
                  : "路由器返回了无法解析的响应。",
              ),
            );
            return;
          }
          resolve({ status, envelope });
        });
        res.on("error", (err: Error) =>
          reject(new IkuaiApiError(err.message || "读取路由器响应失败。")),
        );
      },
    );

    req.on("timeout", () => {
      req.destroy(new IkuaiApiError("连接路由器超时。"));
    });
    req.on("error", (err: Error) => {
      reject(
        err instanceof IkuaiApiError ? err : new IkuaiApiError(err.message || "无法连接到路由器。"),
      );
    });

    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

function asNumber(value: unknown): number | undefined {
  const n = typeof value === "string" ? Number(value) : (value as number);
  return typeof n === "number" && Number.isFinite(n) ? n : undefined;
}

/** 解出信封负载（纯函数，便于单测）：成功取 data→results→合成 rowid，失败抛 IkuaiApiError。 */
export function unwrapEnvelope<T = unknown>(status: number, envelope: Envelope): T {
  const code = asNumber(envelope.code);
  const okCode = code === undefined || SUCCESS_CODES.has(code);
  if (status >= 400 || !okCode) {
    const message =
      typeof envelope.message === "string" && envelope.message
        ? envelope.message
        : `HTTP ${status}${code !== undefined ? ` (code ${code})` : ""}`;
    const details = Array.isArray(envelope.details)
      ? (envelope.details as Array<{ field?: string; type?: string; msg?: string }>)
      : undefined;
    throw new IkuaiApiError(message, {
      code,
      hint: code !== undefined ? ERROR_HINTS[code] : undefined,
      details,
    });
  }
  if (envelope.data !== undefined && envelope.data !== null) return envelope.data as T;
  if (envelope.results !== undefined && envelope.results !== null) return envelope.results as T;
  return { message: envelope.message ?? "ok", rowid: envelope.rowid ?? null } as unknown as T;
}

/** 发起一次 API 调用并解出负载。 */
export async function call<T = unknown>(target: IkuaiTarget, opts: RequestOptions): Promise<T> {
  const { status, envelope } = await rawRequest(target, opts);
  return unwrapEnvelope<T>(status, envelope);
}

function extractItems(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (payload && typeof payload === "object") {
    const obj = payload as Record<string, unknown>;
    for (const key of ["items", "list", "data", "results"]) {
      if (Array.isArray(obj[key])) return obj[key] as unknown[];
    }
  }
  return [];
}

function toList<T>(
  payload: unknown,
  map: (item: Record<string, unknown>) => T,
): IkuaiListResult<T> {
  const items = extractItems(payload).map((item) =>
    map((item && typeof item === "object" ? item : {}) as Record<string, unknown>),
  );
  const total =
    payload && typeof payload === "object"
      ? asNumber((payload as Record<string, unknown>).total)
      : undefined;
  return { items, total };
}

const listQuery = { page: 1, page_size: 500 };

function strField(src: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = src[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return undefined;
}

function numField(src: Record<string, unknown>, keys: string[]): number | undefined {
  for (const key of keys) {
    const n = asNumber(src[key]);
    if (n !== undefined) return n;
  }
  return undefined;
}

function mapSystemInfo(payload: unknown): RouterSystemInfo {
  const src = (payload && typeof payload === "object" ? payload : {}) as Record<string, unknown>;
  const out: RouterSystemInfo = { raw: payload };
  const version = strField(src, [
    "version",
    "soft_version",
    "sys_version",
    "firmware",
    "fw_version",
  ]);
  if (version) out.version = version;
  const model = strField(src, ["model", "product", "machine", "product_name"]);
  if (model) out.model = model;
  const cpu = numField(src, ["cpu", "cpu_rate", "cpu_usage", "system_cpu", "cpuuse"]);
  if (cpu !== undefined) out.cpuPercent = cpu;
  const memUsed = numField(src, ["memory_used", "mem_used", "used"]);
  if (memUsed !== undefined) out.memoryUsedMb = memUsed;
  const memTotal = numField(src, ["memory_total", "mem_total", "total"]);
  if (memTotal !== undefined) out.memoryTotalMb = memTotal;
  const uptime = numField(src, ["up_time", "uptime", "sys_uptime"]);
  if (uptime !== undefined) out.uptimeSeconds = uptime;
  const wanIp = strField(src, ["wan_ip", "internet_ip", "ip_wan"]);
  if (wanIp) out.wanIp = wanIp;
  const lanIp = strField(src, ["lan_ip", "ip_lan"]);
  if (lanIp) out.lanIp = lanIp;
  return out;
}

export function getSystemStatus(target: IkuaiTarget): Promise<RouterSystemInfo> {
  return call<unknown>(target, { method: "GET", path: "/monitoring/system" }).then(mapSystemInfo);
}

function mapOnlineClient(item: Record<string, unknown>): OnlineClient {
  return {
    sessionId: strField(item, ["session_id", "sid", "id"]),
    username: strField(item, ["username", "user"]),
    name: strField(item, ["tagname", "name", "remark"]),
    ip: strField(item, ["ip", "ip_addr", "user_ip"]),
    mac: strField(item, ["mac", "mac_addr"]),
    hostname: strField(item, ["hostname", "host_name"]),
    interface: strField(item, ["interface", "ifname", "bind_ifname"]),
    downloadSpeed: numField(item, ["download_speed", "download", "down_speed"]),
    uploadSpeed: numField(item, ["upload_speed", "upload", "up_speed"]),
    onlineTimeSeconds: numField(item, ["online_time", "connect_time", "up_time"]),
    raw: item,
  };
}

export function listOnlineClients(target: IkuaiTarget): Promise<IkuaiListResult<OnlineClient>> {
  return call<unknown>(target, { method: "GET", path: "/auth/users", query: listQuery }).then(
    (payload) => toList(payload, mapOnlineClient),
  );
}

export function kickClient(target: IkuaiTarget, sessionId: string): Promise<unknown> {
  return call(target, { method: "DELETE", path: `/auth/users/${encodeURIComponent(sessionId)}` });
}

function mapInterface(item: Record<string, unknown>): InterfaceStatus {
  const kindRaw = strField(item, ["type", "iftype", "interface_type"])?.toLowerCase();
  const name = strField(item, ["name", "ifname", "interface", "tagname"]);
  const kind: InterfaceStatus["kind"] =
    kindRaw && kindRaw.includes("wan")
      ? "wan"
      : kindRaw && kindRaw.includes("lan")
        ? "lan"
        : "unknown";
  return {
    name,
    kind,
    ip: strField(item, ["ip", "ip_addr", "ipaddr"]),
    status: strField(item, ["status", "state", "link"]),
    upBps: numField(item, ["up", "upload", "up_speed", "tx"]),
    downBps: numField(item, ["down", "download", "down_speed", "rx"]),
    raw: item,
  };
}

export function getInterfaces(target: IkuaiTarget): Promise<IkuaiListResult<InterfaceStatus>> {
  return call<unknown>(target, { method: "GET", path: "/monitoring/interfaces-status" }).then(
    (payload) => toList(payload, mapInterface),
  );
}

function isEnabled(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") return value.toLowerCase() === "yes" || value === "1";
  if (typeof value === "number") return value !== 0;
  return false;
}

function enabledToApi(enabled: boolean): "yes" | "no" {
  return enabled ? "yes" : "no";
}

function mapStaticRoute(item: Record<string, unknown>): StaticRoute {
  return {
    id: (item.id as string | number) ?? "",
    tagname: strField(item, ["tagname", "name"]),
    dst_addr: strField(item, ["dst_addr"]),
    gateway: strField(item, ["gateway"]),
    netmask: strField(item, ["netmask"]),
    interface: strField(item, ["interface"]),
    prio: numField(item, ["prio"]),
    comment: strField(item, ["comment"]),
    ip_type: strField(item, ["ip_type"]),
    enabled: item.enabled as string | boolean | undefined,
    raw: item,
  };
}

export function staticRouteBody(input: StaticRouteInput): Record<string, unknown> {
  const body: Record<string, unknown> = {
    tagname: input.name,
    interface: input.interface,
    dst_addr: input.dstAddr,
    gateway: input.gateway,
    ip_type: input.ipType ?? "4",
    comment: input.comment ?? "",
    prio: Number.isFinite(input.priority) ? Math.trunc(input.priority as number) : 1,
    enabled: enabledToApi(input.enabled),
  };
  if (input.netmask) body.netmask = input.netmask;
  return body;
}

export function listStaticRoutes(target: IkuaiTarget): Promise<IkuaiListResult<StaticRoute>> {
  return call<unknown>(target, {
    method: "GET",
    path: "/routing/static-routes",
    query: listQuery,
  }).then((payload) => toList(payload, mapStaticRoute));
}

export function createStaticRoute(target: IkuaiTarget, input: StaticRouteInput): Promise<unknown> {
  return call(target, {
    method: "POST",
    path: "/routing/static-routes",
    body: staticRouteBody(input),
  });
}

export function updateStaticRoute(
  target: IkuaiTarget,
  id: string | number,
  input: StaticRouteInput,
): Promise<unknown> {
  return call(target, {
    method: "PUT",
    path: `/routing/static-routes/${encodeURIComponent(String(id))}`,
    body: staticRouteBody(input),
  });
}

export function toggleStaticRoute(
  target: IkuaiTarget,
  id: string | number,
  enabled: boolean,
): Promise<unknown> {
  return call(target, {
    method: "PATCH",
    path: `/routing/static-routes/${encodeURIComponent(String(id))}`,
    body: { enabled: enabledToApi(enabled) },
  });
}

/** 注意：删除走 `/routing/static-rules/{id}`（源码即如此，与增改查的 static-routes 不同）。 */
export function staticRouteDeletePath(id: string | number): string {
  return `/routing/static-rules/${encodeURIComponent(String(id))}`;
}

export function deleteStaticRoute(target: IkuaiTarget, id: string | number): Promise<unknown> {
  return call(target, { method: "DELETE", path: staticRouteDeletePath(id) });
}

function mapDhcpStatic(item: Record<string, unknown>): DhcpStaticBinding {
  return {
    id: (item.id as string | number) ?? "",
    tagname: strField(item, ["tagname", "name"]),
    ip_addr: strField(item, ["ip_addr", "ip"]),
    mac: strField(item, ["mac", "mac_addr"]),
    interface: strField(item, ["interface", "ifname"]),
    gateway: strField(item, ["gateway"]),
    hostname: strField(item, ["hostname", "host_name"]),
    comment: strField(item, ["comment"]),
    enabled: item.enabled as string | boolean | undefined,
    raw: item,
  };
}

export function dhcpStaticBody(input: DhcpStaticBindingInput): Record<string, unknown> {
  const body: Record<string, unknown> = {
    tagname: input.name,
    ip_addr: input.ipAddr,
    mac: input.mac,
    interface: input.interface,
    enabled: enabledToApi(input.enabled),
  };
  if (input.gateway) body.gateway = input.gateway;
  if (input.hostname) body.hostname = input.hostname;
  if (input.comment !== undefined) body.comment = input.comment;
  return body;
}

export function listDhcpStatic(target: IkuaiTarget): Promise<IkuaiListResult<DhcpStaticBinding>> {
  return call<unknown>(target, {
    method: "GET",
    path: "/network/dhcp/static",
    query: listQuery,
  }).then((payload) => toList(payload, mapDhcpStatic));
}

export function createDhcpStatic(
  target: IkuaiTarget,
  input: DhcpStaticBindingInput,
): Promise<unknown> {
  return call(target, {
    method: "POST",
    path: "/network/dhcp/static",
    body: dhcpStaticBody(input),
  });
}

export function updateDhcpStatic(
  target: IkuaiTarget,
  id: string | number,
  input: DhcpStaticBindingInput,
): Promise<unknown> {
  return call(target, {
    method: "PUT",
    path: `/network/dhcp/static/${encodeURIComponent(String(id))}`,
    body: dhcpStaticBody(input),
  });
}

export function toggleDhcpStatic(
  target: IkuaiTarget,
  id: string | number,
  enabled: boolean,
): Promise<unknown> {
  return call(target, {
    method: "PATCH",
    path: `/network/dhcp/static/${encodeURIComponent(String(id))}`,
    body: { enabled: enabledToApi(enabled) },
  });
}

export function deleteDhcpStatic(target: IkuaiTarget, id: string | number): Promise<unknown> {
  return call(target, {
    method: "DELETE",
    path: `/network/dhcp/static/${encodeURIComponent(String(id))}`,
  });
}

function mapAclRule(item: Record<string, unknown>): AclRule {
  const addr = (value: unknown): string | undefined => {
    if (typeof value === "string") return value;
    if (value && typeof value === "object") {
      const custom = (value as Record<string, unknown>).custom;
      if (Array.isArray(custom)) return custom.filter((v) => typeof v === "string").join(",");
    }
    return undefined;
  };
  const port = (value: unknown): string | undefined => {
    if (typeof value === "string") return value;
    if (typeof value === "number") return String(value);
    if (value && typeof value === "object") {
      const custom = (value as Record<string, unknown>).custom;
      if (Array.isArray(custom)) return custom.map((v) => String(v)).join(",");
    }
    return undefined;
  };
  return {
    id: item.id as string | number | undefined,
    tagname: strField(item, ["tagname", "name"]),
    action: strField(item, ["action"]),
    protocol: strField(item, ["protocol"]),
    src_addr: addr(item.src_addr),
    dst_addr: addr(item.dst_addr),
    src_port: port(item.src_port),
    dst_port: port(item.dst_port),
    enabled: item.enabled as string | boolean | undefined,
    raw: item,
  };
}

export function listAclRules(target: IkuaiTarget): Promise<IkuaiListResult<AclRule>> {
  return call<unknown>(target, {
    method: "GET",
    path: "/security/acl-rules",
    query: listQuery,
  }).then((payload) => toList(payload, mapAclRule));
}

export { isEnabled };
