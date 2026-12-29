import { normalizeInitialPath } from "../preview/proxy-session";
import { formatEndpointHost, selectServiceEndpoint } from "../ssh/endpoints";
import { getSshHostRecord } from "../ssh/store";
import { isLanServiceHost } from "./store";
import type { LanServiceAccessMode, LanServiceRecord, LanServiceUpstreamHostPolicy } from "./types";

export type ResolvedLanUpstream = {
  accessMode: LanServiceAccessMode;
  hostId?: string;
  /**
   * 交给隧道/直连的目标地址。`accessMode === "ssh"` 时这是**远端主机视角**的地址，
   * 由远端 sshd 解析，绝不能填控制台侧看到的地址。
   */
  targetHost: string;
  port: number;
  scheme: "http" | "https";
  /** 已合并查询参数的入口路径，始终以 `/` 开头 */
  entryPath: string;
  /** 命中的连接端点标签，仅 policy=endpoint 时有值 */
  endpointLabel?: string;
};

/**
 * 由服务实际绑定地址推导上游主机策略：
 * 全网卡 → 用主机首个有效连接端点；仅回环 → 必须走 127.0.0.1；具体 IP → 精确匹配该地址。
 */
export function upstreamPolicyFromBindHost(bindHost?: string): LanServiceUpstreamHostPolicy {
  const raw = (bindHost ?? "")
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (!raw || raw === "0.0.0.0" || raw === "*" || raw === "::" || /^::?$/.test(raw)) {
    return "endpoint";
  }
  if (raw === "localhost" || raw.startsWith("127.") || raw === "::1") return "loopback";
  return "custom";
}

/** 把「初始路径」与「查询参数」合成一个入口路径；已有的 `?` 用 `&` 续接。 */
export function buildLanEntryPath(record: Pick<LanServiceRecord, "initialPath" | "query">): string {
  const path = normalizeInitialPath(record.initialPath);
  if (!record.query) return path;
  return path.includes("?") ? `${path}&${record.query}` : `${path}?${record.query}`;
}

/**
 * 解析记录的实际上游。`policy === "endpoint"` 时实时查询 SSH 主机的连接端点表，
 * 因此用户改了内网 IP 后无需重新注册即刻生效。
 */
export function resolveLanServiceUpstream(record: LanServiceRecord): ResolvedLanUpstream {
  if (!Number.isInteger(record.port) || record.port < 1 || record.port > 65535) {
    throw new Error(`服务「${record.name}」的端口无效。`);
  }

  let targetHost = "127.0.0.1";
  let endpointLabel: string | undefined;

  if (record.upstreamHostPolicy === "custom") {
    const customHost = (record.customHost ?? "").replace(/^\[|\]$/g, "").trim();
    if (!isLanServiceHost(customHost)) {
      throw new Error(`服务「${record.name}」未配置有效的内网地址。`);
    }
    targetHost = customHost;
  } else if (record.upstreamHostPolicy === "endpoint") {
    if (!record.hostId) {
      throw new Error(`服务「${record.name}」需要关联一台 SSH 主机才能解析内网地址。`);
    }
    const host = getSshHostRecord(record.hostId);
    if (!host) {
      throw new Error(`服务「${record.name}」关联的 SSH 主机已不存在，请重新选择。`);
    }
    const lan = selectServiceEndpoint(host.endpoints, { scope: "lan" });
    if (lan) {
      targetHost = lan.host;
      endpointLabel = lan.label;
    } else if (record.accessMode === "ssh") {
      // 没有局域网入口时，隧道已经在目标主机上，回环比公网域名更可靠（后者常触发 NAT 回环）
      targetHost = "127.0.0.1";
    } else {
      const any = selectServiceEndpoint(host.endpoints);
      if (!any) {
        throw new Error(`服务「${record.name}」关联的主机没有可用的连接端点。`);
      }
      targetHost = any.host;
      endpointLabel = any.label;
    }
  }

  return {
    accessMode: record.accessMode,
    hostId: record.accessMode === "ssh" ? record.hostId : undefined,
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
