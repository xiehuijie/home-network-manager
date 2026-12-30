/**
 * iKuai 路由器「经典 Web API」客户端。
 *
 * 该 API 即路由器自带 Web 管理后台使用的接口，兼容爱快 3.x 与 iKuaiOS 4.x：
 * - 登录：`POST /Action/login`，body `{username, passwd:md5(password), pass:base64("salt_11"+md5), remember_password}`，
 *   成功后经 `Set-Cookie: sess_key=<32hex>` 下发会话；
 * - 调用：`POST /Action/call`，body `{func_name, action, param}`，`action` 为字符串（show/add/edit/del/up/down），
 *   `param.TYPE` 为逗号分隔字符串（如 `"total,data"`、`"sysstat"`），Cookie 携带 `sess_key`；
 * - 双信封：4.x 返回 `{code, message, results}`（成功 `code===0`），3.x 返回 `{Result, ErrMsg, Data}`
 *   （登录成功 `Result:10000`、写操作成功 `Result:30000` 或 `ErrMsg:"Success"`）；
 * - 自签证书：使用 node:https 且 `rejectUnauthorized:false`；会话过期（`code:1008` / `ErrMsg` 含登录态失效）时重登重试一次。
 *
 * 字段映射一律容错并保留 `raw`，因为不同固件返回字段名存在差异，读取失败时错误信息透出路由器原始 message 便于定位。
 */

import { createHash } from "node:crypto";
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

const DEFAULT_TIMEOUT_MS = 15_000;
const LOGIN_PATH = "/Action/login";
const CALL_PATH = "/Action/call";
/** 会话缓存有效期；过期或收到登录态失效响应即重登。iKuai Web 会话一般远长于此。 */
const SESSION_TTL_MS = 30 * 60_000;

export type IkuaiTarget = {
  baseUrl: string;
  username: string;
  password: string;
};

const ERROR_HINTS: Record<number, string> = {
  1003: "该固件不支持所请求的功能（func_name 不存在或被禁用）。",
  1005: "登录用户名或密码错误。",
  1007: "当前账号无该操作的权限。",
  1008: "路由器会话已过期，将自动重新登录。",
  2006: "业务校验失败，请检查参数取值。",
  2007: "请求参数中的 TYPE 不被该功能支持。",
  3001: "请求参数有误，请检查必填项。",
  10001: "登录用户名或密码错误。",
};

export class IkuaiApiError extends Error {
  code?: number;
  hint?: string;
  /** 会话失效标志：上层可据此触发一次重登重试。 */
  authExpired?: boolean;
  constructor(message: string, options?: { code?: number; hint?: string; authExpired?: boolean }) {
    super(message);
    this.name = "IkuaiApiError";
    this.code = options?.code;
    this.hint = options?.hint;
    this.authExpired = options?.authExpired;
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

function parseJsonTolerant(text: string): Record<string, unknown> | null {
  if (!text) return null;
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    try {
      const parsed = JSON.parse(sanitizeNil(text)) as unknown;
      return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }
}

export function md5Hex(input: string): string {
  return createHash("md5").update(input, "utf8").digest("hex").toLowerCase();
}

/** 登录口令：passwd = 单次 md5(明文)，pass = base64("salt_11" + passwd)。 */
export function loginBody(username: string, password: string): Record<string, unknown> {
  const passwd = md5Hex(password);
  const pass = Buffer.from(`salt_11${passwd}`, "utf8").toString("base64");
  return { username, passwd, pass, remember_password: "" };
}

function originOf(baseUrl: string): URL {
  const trimmed = baseUrl.replace(/\/+$/, "").trim();
  const url = new URL(trimmed);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new IkuaiApiError("仅支持 http:// 或 https:// 管理地址。");
  }
  return url;
}

function joinPath(base: URL, path: string): string {
  const root = base.pathname.replace(/\/+$/, "");
  return `${root}${path}` || path;
}

type RawResult = {
  status: number;
  json: Record<string, unknown> | null;
  sessKey?: string;
};

/** 底层 POST：返回 HTTP 状态、解析后的 JSON 信封与登录时下发的 sess_key。永不抛网络以外的业务错误。 */
function post(
  base: URL,
  path: string,
  body: unknown,
  cookie?: string,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<RawResult> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body ?? {});
    const isHttps = base.protocol === "https:";
    const headers: Record<string, string> = {
      Accept: "application/json",
      "Content-Type": "application/json;charset=UTF-8",
      "Content-Length": String(Buffer.byteLength(payload, "utf8")),
      Origin: `${base.protocol}//${base.host}`,
      Referer: `${base.protocol}//${base.host}/`,
      isajax: "1",
    };
    if (cookie) headers.Cookie = cookie;

    const transport = isHttps ? https : (http as unknown as typeof https);
    const req = transport.request(
      {
        hostname: base.hostname,
        port: base.port ? Number(base.port) : undefined,
        path: joinPath(base, path),
        method: "POST",
        headers,
        timeout: timeoutMs,
        ...(isHttps ? { rejectUnauthorized: false } : {}),
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8").trim();
          const json = parseJsonTolerant(text);
          let sessKey: string | undefined;
          const rawCookies = res.headers["set-cookie"];
          if (Array.isArray(rawCookies)) {
            for (const entry of rawCookies) {
              const match = /(?:^|;\s*)sess_key=([^;]+)/.exec(entry);
              if (match?.[1]) sessKey = match[1];
            }
          }
          resolve({ status: res.statusCode ?? 0, json, sessKey });
        });
        res.on("error", (err: Error) =>
          reject(new IkuaiApiError(err.message || "读取路由器响应失败。")),
        );
      },
    );

    req.on("timeout", () => req.destroy(new IkuaiApiError("连接路由器超时。")));
    req.on("error", (err: Error) => {
      reject(
        err instanceof IkuaiApiError ? err : new IkuaiApiError(err.message || "无法连接到路由器。"),
      );
    });
    req.write(payload);
    req.end();
  });
}

function asNumber(value: unknown): number | undefined {
  const n = typeof value === "string" ? Number(value) : (value as number);
  return typeof n === "number" && Number.isFinite(n) ? n : undefined;
}

function errMsgValue(json: Record<string, unknown>): string {
  const v = json.ErrMsg ?? json.errMsg ?? json.errmsg ?? json.message;
  return typeof v === "string" ? v : "";
}

/** 判断一次响应是否成功，并抽取业务负载（results/Data/data）。 */
function unwrapCall(json: Record<string, unknown>): unknown {
  const code = asNumber(json.code);
  if (code !== undefined) {
    // 4.x 新信封
    if (code === 0) {
      return json.results ?? json.Data ?? json.data ?? null;
    }
    throw new IkuaiApiError(
      typeof json.message === "string" && json.message ? json.message : `操作失败 (code ${code})`,
      {
        code,
        hint: ERROR_HINTS[code],
        authExpired: code === 1008,
      },
    );
  }
  // 3.x 经典信封
  const result = asNumber(json.Result);
  const msg = errMsgValue(json);
  const success = result === 30000 || result === 10000 || /success/i.test(msg);
  if (!success) {
    const expired = /login|authentication|会话|未登录/i.test(msg);
    throw new IkuaiApiError(msg || `操作失败 (Result ${result ?? "unknown"})`, {
      code: result,
      hint: result !== undefined ? ERROR_HINTS[result] : undefined,
      authExpired: expired,
    });
  }
  if (json.Data !== undefined) return json.Data;
  if (json.data !== undefined) return json.data;
  if (json.results !== undefined) return json.results;
  return { RowId: json.RowId ?? null, message: msg || "ok" };
}

type CachedSession = { cookie: string; sessKey: string; createdAt: number };

const sessionCache = new Map<string, CachedSession>();

function sessionKey(target: IkuaiTarget): string {
  const base = originOf(target.baseUrl).toString();
  return `${base}|${target.username}`;
}

async function login(target: IkuaiTarget): Promise<CachedSession> {
  if (!target.username || !target.password) {
    throw new IkuaiApiError("缺少登录用户名或密码。");
  }
  const base = originOf(target.baseUrl);
  const { status, json, sessKey } = await post(
    base,
    LOGIN_PATH,
    loginBody(target.username, target.password),
  );
  if (!json) {
    throw new IkuaiApiError(
      status >= 400
        ? `路由器返回错误 (HTTP ${status})。`
        : "登录响应无法解析，请检查管理地址是否为 iKuai 后台。",
    );
  }
  const code = asNumber(json.code);
  const result = asNumber(json.Result);
  const msg = errMsgValue(json);
  const ok = (code !== undefined && code === 0) || result === 10000 || /success/i.test(msg);
  if (!ok || !sessKey) {
    const failCode = code !== undefined ? code : result;
    throw new IkuaiApiError(msg || "登录失败，请检查用户名与密码。", {
      code: failCode,
      hint: failCode !== undefined ? ERROR_HINTS[failCode] : undefined,
    });
  }
  const cookie = `sess_key=${sessKey}; username=${target.username}; login=1`;
  const session: CachedSession = { cookie, sessKey, createdAt: Date.now() };
  sessionCache.set(sessionKey(target), session);
  return session;
}

function freshSession(target: IkuaiTarget): CachedSession | undefined {
  const cached = sessionCache.get(sessionKey(target));
  if (!cached) return undefined;
  if (Date.now() - cached.createdAt > SESSION_TTL_MS) {
    sessionCache.delete(sessionKey(target));
    return undefined;
  }
  return cached;
}

/** 发起一次已认证的 `/Action/call`，会话缺失时登录、失效时重登重试一次。 */
export async function call(
  target: IkuaiTarget,
  funcName: string,
  action: string,
  param: Record<string, unknown>,
): Promise<unknown> {
  const base = originOf(target.baseUrl);
  let session = freshSession(target) ?? (await login(target));

  const send = async (): Promise<Record<string, unknown> | null> => {
    const { json } = await post(
      base,
      CALL_PATH,
      { func_name: funcName, action, param },
      session.cookie,
    );
    return json;
  };

  let json = await send();
  if (json && isAuthExpiredJson(json)) {
    sessionCache.delete(sessionKey(target));
    session = await login(target);
    json = await send();
  }
  if (!json) {
    throw new IkuaiApiError("路由器返回了无法解析的响应，请确认管理地址与协议。");
  }
  return unwrapCall(json);
}

function isAuthExpiredJson(json: Record<string, unknown>): boolean {
  const code = asNumber(json.code);
  if (code === 1008 || code === 1005) return true;
  const msg = errMsgValue(json);
  if (/no login|login authentication|未登录|会话过期|会话失效/i.test(msg)) return true;
  const result = asNumber(json.Result);
  return result !== undefined && result !== 30000 && result !== 10000 && /login|auth/i.test(msg);
}

function clearSession(target: IkuaiTarget): void {
  sessionCache.delete(sessionKey(target));
}

/** 供监控/路由层复用：把持久化记录转换为调用目标。 */
export function targetOf(record: {
  baseUrl: string;
  username: string;
  password: string;
}): IkuaiTarget {
  return { baseUrl: record.baseUrl, username: record.username, password: record.password };
}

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

/** 解析形如 "9.98%" 或数字的 CPU 采样（可能是字符串数组，取末位最新采样）。 */
function parseCpuPercent(value: unknown): number | undefined {
  if (typeof value === "number") return value;
  if (typeof value === "string") {
    const n = Number(value.replace(/%/g, "").trim());
    return Number.isFinite(n) ? n : undefined;
  }
  if (Array.isArray(value) && value.length > 0) {
    return parseCpuPercent(value[value.length - 1]);
  }
  return undefined;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** 从负载对象中抽取列表数组与总数，兼容 `{total,data}`、数组、`{items}` 等多种返回形态。 */
function extractList(payload: unknown): { rows: Record<string, unknown>[]; total?: number } {
  if (Array.isArray(payload)) {
    return { rows: payload.map((item) => asRecord(item)) };
  }
  const obj = asRecord(payload);
  for (const key of ["data", "items", "list", "results"]) {
    if (Array.isArray(obj[key])) {
      return {
        rows: (obj[key] as unknown[]).map((item) => asRecord(item)),
        total: asNumber(obj.total),
      };
    }
  }
  return { rows: [], total: asNumber(obj.total) };
}

function toList<T>(
  payload: unknown,
  map: (item: Record<string, unknown>) => T,
): IkuaiListResult<T> {
  const { rows, total } = extractList(payload);
  return { items: rows.map(map), total };
}

const listParam = (limit = 500): Record<string, unknown> => ({
  TYPE: "total,data",
  limit: `0,${limit}`,
  ORDER_BY: "",
  ORDER: "",
});

function isEnabled(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string")
    return value.toLowerCase() === "yes" || value === "1" || value === "true";
  if (typeof value === "number") return value !== 0;
  return false;
}

function enabledToApi(enabled: boolean): "yes" | "no" {
  return enabled ? "yes" : "no";
}

function mapSystemInfo(payload: unknown): RouterSystemInfo {
  const root = asRecord(payload);
  const verinfo = asRecord(root.verinfo);
  const out: RouterSystemInfo = { raw: payload };

  const version = strField(verinfo, ["verstring", "version", "ver"]) ?? strField(root, ["version"]);
  if (version) out.version = version;
  const model = strField(verinfo, ["modelname", "model"]) ?? strField(root, ["model", "hostname"]);
  if (model) out.model = model;
  const hostname = strField(root, ["hostname"]);
  if (hostname && !model) out.model = hostname;

  const uptime = numField(root, ["uptime", "up_time"]);
  if (uptime !== undefined) out.uptimeSeconds = uptime;

  const cpu = parseCpuPercent(root.cpu);
  if (cpu !== undefined) out.cpuPercent = cpu;

  const mem = asRecord(root.memory);
  const memTotal = numField(mem, ["total"]);
  const memUsed = numField(mem, ["used"]);
  if (memTotal !== undefined) out.memoryTotalMb = memTotal;
  if (memUsed !== undefined) out.memoryUsedMb = memUsed;

  const wanIp = strField(root, ["wan_ip", "ip_addr", "internet_ip"]);
  if (wanIp) out.wanIp = wanIp;

  const onlineUser = asRecord(root.online_user);
  const onlineCount = numField(onlineUser, ["count"]) ?? numField(root, ["online_user_count"]);
  if (onlineCount !== undefined) out.onlineClientCount = onlineCount;

  return out;
}

type SystemStrategy = { func: string; action: string; param: Record<string, unknown> };

const SYSTEM_STRATEGIES: SystemStrategy[] = [
  { func: "homepage", action: "show", param: { TYPE: "sysstat" } },
  { func: "homepage", action: "show", param: { TYPE: "all" } },
  { func: "sysstat", action: "show", param: { TYPE: "verinfo,cpu,memory,stream" } },
];

/** 依次尝试多种系统状态读取方式，命中第一个可用固件响应即返回（兼容 3.x / 4.x）。 */
export async function getSystemStatus(target: IkuaiTarget): Promise<RouterSystemInfo> {
  let lastErr: unknown;
  for (const strategy of SYSTEM_STRATEGIES) {
    try {
      const payload = await call(target, strategy.func, strategy.action, strategy.param);
      const info = mapSystemInfo(payload);
      if (info.version || info.model || info.cpuPercent !== undefined || info.raw !== undefined) {
        return info;
      }
    } catch (err) {
      lastErr = err;
      // 1003（func 不存在）继续尝试下一种；其余错误也尝试回退，最后统一抛出
    }
  }
  if (lastErr instanceof IkuaiApiError) throw lastErr;
  throw new IkuaiApiError("无法读取路由器系统状态，请确认已开启 Web 后台并可正常登录。");
}

function mapOnlineClient(item: Record<string, unknown>): OnlineClient {
  const onlineTime = strField(item, ["uptime", "online_time"]);
  return {
    sessionId: strField(item, ["id", "session_id", "sid"]),
    username: strField(item, ["username", "user"]),
    name: strField(item, ["termname", "tagname", "name", "comment"]),
    ip: strField(item, ["ip_addr", "ip", "user_ip"]),
    mac: strField(item, ["mac", "mac_addr"]),
    hostname: strField(item, ["hostname", "host_name"]),
    interface: strField(item, ["interface", "ifname"]),
    downloadSpeed: numField(item, ["download", "down_speed"]),
    uploadSpeed: numField(item, ["upload", "up_speed"]),
    onlineTimeSeconds: onlineTime
      ? Number(onlineTime) || undefined
      : numField(item, ["connect_time"]),
    raw: item,
  };
}

/** 在线终端：优先 monitor_lanip（全量终端），回退 ppp_online（认证会话，可用于踢下线）。 */
export async function listOnlineClients(
  target: IkuaiTarget,
): Promise<IkuaiListResult<OnlineClient>> {
  let lastErr: unknown;
  for (const strategy of [
    {
      func: "monitor_lanip",
      param: { TYPE: "data,total", limit: "0,500", ORDER_BY: "ip_addr_int", ORDER: "asc" },
    },
    { func: "monitor_lanip", param: { TYPE: "all" } },
    { func: "ppp_online", param: { TYPE: "data", FILTER1: "" } },
  ]) {
    try {
      const payload = await call(target, strategy.func, "show", strategy.param);
      return toList(payload, mapOnlineClient);
    } catch (err) {
      lastErr = err;
    }
  }
  if (lastErr instanceof IkuaiApiError) throw lastErr;
  throw new IkuaiApiError("无法读取在线终端列表。");
}

/** 踢下线：爱快本地 API 对认证会话使用 ppp_online + del + {id}。 */
export function kickClient(target: IkuaiTarget, sessionId: string): Promise<unknown> {
  const numeric = asNumber(sessionId);
  return call(target, "ppp_online", "del", { id: numeric !== undefined ? numeric : sessionId });
}

function mapInterface(item: Record<string, unknown>): InterfaceStatus {
  const name = strField(item, ["ifname", "name", "interface", "parent_interface"]);
  const kindRaw = (name ?? "").toLowerCase();
  const kind: InterfaceStatus["kind"] = /wan|adsl|pppoe|wan\d|dial/.test(kindRaw)
    ? "wan"
    : /lan|br\d|switch/.test(kindRaw)
      ? "lan"
      : "unknown";
  return {
    name,
    kind,
    ip: strField(item, ["ip_addr", "ip", "ipaddr"]),
    status: strField(item, ["status", "result", "link"]),
    upBps: numField(item, ["upload", "up_speed", "tx", "total_up"]),
    downBps: numField(item, ["download", "down_speed", "rx", "total_down"]),
    raw: item,
  };
}

export async function getInterfaces(
  target: IkuaiTarget,
): Promise<IkuaiListResult<InterfaceStatus>> {
  let lastErr: unknown;
  for (const param of [{ TYPE: "iface_stream" }, { TYPE: "iface_check,iface_stream,ether_info" }]) {
    try {
      const payload = await call(target, "monitor_iface", "show", param);
      return toList(payload, mapInterface);
    } catch (err) {
      lastErr = err;
    }
  }
  if (lastErr instanceof IkuaiApiError) throw lastErr;
  throw new IkuaiApiError("无法读取接口状态。");
}

/** 读取可能为 "yes"/"no"、布尔或数字的启用开关，规整为受控联合类型。 */
function enabledField(item: Record<string, unknown>): string | boolean | undefined {
  const v = item.enabled ?? item.enable;
  if (typeof v === "string" || typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  return undefined;
}

function mapStaticRoute(item: Record<string, unknown>): StaticRoute {
  return {
    id: (item.id as string | number) ?? "",
    tagname: strField(item, ["tagname", "name"]),
    dst_addr: strField(item, ["dst_addr", "dstaddr", "dst"]),
    gateway: strField(item, ["gateway", "gwaddr"]),
    netmask: strField(item, ["dst_mask", "netmask", "mask"]),
    interface: strField(item, ["interface", "wan", "ifname"]),
    prio: numField(item, ["metric", "prio", "seq"]),
    comment: strField(item, ["comment"]),
    ip_type: strField(item, ["ip_type"]),
    enabled: enabledField(item),
    raw: item,
  };
}

/** 静态路由写入体（爱快 static_rt 字段：目的地址/掩码/网关/线路/metric）。 */
export function staticRouteBody(input: StaticRouteInput): Record<string, unknown> {
  const body: Record<string, unknown> = {
    dst_addr: input.dstAddr,
    gateway: input.gateway,
    interface: input.interface,
    comment: input.comment ?? "",
    metric: Number.isFinite(input.priority) ? Math.trunc(input.priority as number) : 1,
  };
  if (input.netmask) body.dst_mask = input.netmask;
  if (input.name) body.tagname = input.name;
  return body;
}

export async function listStaticRoutes(target: IkuaiTarget): Promise<IkuaiListResult<StaticRoute>> {
  const payload = await call(target, "static_rt", "show", listParam(200));
  return toList(payload, mapStaticRoute);
}

export function createStaticRoute(target: IkuaiTarget, input: StaticRouteInput): Promise<unknown> {
  return call(target, "static_rt", "add", staticRouteBody(input));
}

export function updateStaticRoute(
  target: IkuaiTarget,
  id: string | number,
  input: StaticRouteInput,
): Promise<unknown> {
  const numeric = asNumber(id);
  return call(target, "static_rt", "edit", {
    ...staticRouteBody(input),
    id: numeric !== undefined ? numeric : id,
  });
}

/** 启用/停用：部分固件无独立开关，退化为 edit 携带 enable 字段，失败时由上层透出固件消息。 */
export function toggleStaticRoute(
  target: IkuaiTarget,
  id: string | number,
  enabled: boolean,
): Promise<unknown> {
  const numeric = asNumber(id);
  return call(target, "static_rt", "edit", {
    id: numeric !== undefined ? numeric : id,
    enable: enabledToApi(enabled),
  });
}

export function deleteStaticRoute(target: IkuaiTarget, id: string | number): Promise<unknown> {
  const numeric = asNumber(id);
  return call(target, "static_rt", "del", { id: numeric !== undefined ? numeric : id });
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
    enabled: enabledField(item),
    raw: item,
  };
}

/** DHCP 静态绑定写入体（爱快 dhcp_static 字段：ip_addr/mac/interface/comment/enabled）。 */
export function dhcpStaticBody(input: DhcpStaticBindingInput): Record<string, unknown> {
  const body: Record<string, unknown> = {
    ip_addr: input.ipAddr,
    mac: input.mac,
    interface: input.interface,
    comment: input.comment ?? "",
    enabled: enabledToApi(input.enabled),
  };
  if (input.name) body.tagname = input.name;
  if (input.gateway) body.gateway = input.gateway;
  if (input.hostname) body.hostname = input.hostname;
  return body;
}

const DHCP_LIST_STRATEGIES: Array<{ func: string; param: Record<string, unknown> }> = [
  { func: "dhcp_static", param: listParam(500) },
  { func: "dhcp_addr_bind", param: listParam(500) },
];

export async function listDhcpStatic(
  target: IkuaiTarget,
): Promise<IkuaiListResult<DhcpStaticBinding>> {
  let lastErr: unknown;
  for (const strategy of DHCP_LIST_STRATEGIES) {
    try {
      const payload = await call(target, strategy.func, "show", strategy.param);
      const list = toList(payload, mapDhcpStatic);
      if (list.items.length > 0) return list;
      lastErr = undefined;
      // 命中空列表也视为该 func 可用，但继续探测另一 func 以防命名不同导致误空
    } catch (err) {
      lastErr = err;
    }
  }
  if (lastErr instanceof IkuaiApiError) throw lastErr;
  return toList(await call(target, "dhcp_static", "show", listParam(500)), mapDhcpStatic);
}

export function createDhcpStatic(
  target: IkuaiTarget,
  input: DhcpStaticBindingInput,
): Promise<unknown> {
  return call(target, "dhcp_static", "add", dhcpStaticBody(input));
}

export function updateDhcpStatic(
  target: IkuaiTarget,
  id: string | number,
  input: DhcpStaticBindingInput,
): Promise<unknown> {
  const numeric = asNumber(id);
  return call(target, "dhcp_static", "edit", {
    ...dhcpStaticBody(input),
    id: numeric !== undefined ? numeric : id,
  });
}

export function toggleDhcpStatic(
  target: IkuaiTarget,
  id: string | number,
  enabled: boolean,
): Promise<unknown> {
  const numeric = asNumber(id);
  return call(target, "dhcp_static", "edit", {
    id: numeric !== undefined ? numeric : id,
    enabled: enabledToApi(enabled),
  });
}

export function deleteDhcpStatic(target: IkuaiTarget, id: string | number): Promise<unknown> {
  const numeric = asNumber(id);
  return call(target, "dhcp_static", "del", { id: numeric !== undefined ? numeric : id });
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
    tagname: strField(item, ["tagname", "comment", "name"]),
    action: strField(item, ["action"]),
    protocol: strField(item, ["proto", "protocol"]),
    src_addr: addr(item.src_addr),
    dst_addr: addr(item.dst_addr),
    src_port: port(item.src_port),
    dst_port: port(item.dst_port),
    enabled: enabledField(item),
    raw: item,
  };
}

export async function listAclRules(target: IkuaiTarget): Promise<IkuaiListResult<AclRule>> {
  const payload = await call(target, "acl", "show", listParam(500));
  return toList(payload, mapAclRule);
}

export { isEnabled, clearSession };
