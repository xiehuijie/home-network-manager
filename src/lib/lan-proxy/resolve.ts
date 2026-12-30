import { normalizeInitialPath } from "../preview/proxy-session";
import { formatEndpointHost, selectServiceEndpoint } from "../ssh/endpoints";
import { getSshHostRecord } from "../ssh/store";
import { isLanServiceHost } from "./store";
import type { LanServiceRecord } from "./types";

export type ResolvedLanUpstream = {
  /** 面板转发时直连的内网地址 */
  targetHost: string;
  port: number;
  scheme: "http" | "https";
  /** 已合并查询参数的入口路径，始终以 `/` 开头 */
  entryPath: string;
  /** 地址留空时命中的连接端点标签 */
  endpointLabel?: string;
};

/**
 * 自动注册用：探测到的绑定地址是具体非回环地址时直接作为内网地址；
 * 全网卡或回环写法返回空串，表示交给关联主机的首个有效连接端点推导。
 */
export function resolveAutoServiceHost(bindHost?: string): string {
  const raw = (bindHost ?? "").trim().replace(/^\[|\]$/g, "");
  if (!raw) return "";
  const lower = raw.toLowerCase();
  if (lower === "0.0.0.0" || lower === "*" || lower === "::" || /^::?$/.test(lower)) return "";
  if (lower === "localhost" || lower.startsWith("127.") || lower === "::1") return "";
  return isLanServiceHost(raw) ? raw : "";
}

/** 把「初始路径」与「查询参数」合成一个入口路径；已有的 `?` 用 `&` 续接。 */
export function buildLanEntryPath(record: Pick<LanServiceRecord, "initialPath" | "query">): string {
  const path = normalizeInitialPath(record.initialPath);
  if (!record.query) return path;
  return path.includes("?") ? `${path}&${record.query}` : `${path}?${record.query}`;
}

/**
 * 解析记录的实际内网地址：显式填写的地址优先，留空时取关联主机的首个有效连接端点。
 * 端点每次解析时实时读取，因此用户改了主机内网 IP 后无需重新登记即刻生效。
 */
export function resolveLanServiceUpstream(record: LanServiceRecord): ResolvedLanUpstream {
  if (!Number.isInteger(record.port) || record.port < 1 || record.port > 65535) {
    throw new Error(`服务「${record.name}」的端口无效。`);
  }

  let targetHost = (record.host ?? "").replace(/^\[|\]$/g, "").trim();
  let endpointLabel: string | undefined;

  if (targetHost) {
    if (!isLanServiceHost(targetHost)) {
      throw new Error(`服务「${record.name}」的内网地址格式无效。`);
    }
  } else if (record.hostId) {
    const host = getSshHostRecord(record.hostId);
    if (!host) {
      throw new Error(`服务「${record.name}」关联的 SSH 主机已不存在，请重新选择。`);
    }
    const endpoint =
      selectServiceEndpoint(host.endpoints, { scope: "lan" }) ??
      selectServiceEndpoint(host.endpoints);
    if (!endpoint) {
      throw new Error(`服务「${record.name}」关联的主机没有可用的连接端点。`);
    }
    targetHost = endpoint.host;
    endpointLabel = endpoint.label;
  } else {
    throw new Error(`服务「${record.name}」未填写内网地址，也未关联可推导地址的主机。`);
  }

  return {
    targetHost,
    port: record.port,
    scheme: record.scheme,
    entryPath: buildLanEntryPath(record),
    endpointLabel,
  };
}

/** 浏览器内网直连地址，用于 IP 形态访问与列表展示。 */
export function buildLanDirectUrl(upstream: ResolvedLanUpstream): string {
  const hostForUrl = formatEndpointHost(upstream.targetHost);
  const isDefaultPort =
    (upstream.scheme === "http" && upstream.port === 80) ||
    (upstream.scheme === "https" && upstream.port === 443);
  return `${upstream.scheme}://${hostForUrl}${isDefaultPort ? "" : `:${upstream.port}`}${upstream.entryPath}`;
}
