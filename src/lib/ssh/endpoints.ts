import { randomUUID } from "node:crypto";
import { isIP } from "node:net";

import type { SshHostEndpoint, SshHostEndpointInput, SshHostEndpointScope } from "./types";

/** 去除 URL 写法的方括号，但拒绝把路径、凭据或端口混进地址字段。 */
export function normalizeEndpointHost(value: string): string {
  let host = value.trim();
  if (host.startsWith("[") && host.endsWith("]")) {
    host = host.slice(1, -1).trim();
  }
  if (!host) {
    throw new Error("SSH 入口地址不能为空。");
  }
  if (
    /[\s/\\@?#\0]/.test(host) ||
    (host.includes(":") && !isIP(host)) ||
    host.startsWith("[") ||
    host.endsWith("]")
  ) {
    throw new Error(
      "SSH 入口地址格式无效：请填写 IP 或域名，不要包含协议、路径、用户名或端口（IPv6 可带方括号）。",
    );
  }
  return host;
}

function isPrivateIPv4(host: string): boolean {
  const parts = host.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part))) return false;
  const [a, b] = parts;
  return (
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

/** 只作为表单建议；域名和 IPv6 是否属于内网仍由用户决定。 */
export function suggestEndpointScope(host: string): SshHostEndpointScope {
  const normalized = host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (normalized === "localhost" || isPrivateIPv4(normalized)) return "lan";
  if (normalized.includes(":")) {
    const first = normalized.split(":")[0] ?? "";
    const prefix = Number.parseInt(first || "ffff", 16);
    if (Number.isFinite(prefix)) {
      // fc00::/7（唯一本地地址）与 fe80::/10（链路本地地址）
      if ((prefix & 0xfe00) === 0xfc00 || (prefix & 0xffc0) === 0xfe80) return "lan";
    }
  }
  return "public";
}

/** 仅把旧记录转换成可用入口；严格校验由 normalizeSshEndpoints 负责。 */
export function migrateLegacyEndpoint(
  hostId: string,
  host: string,
  port: number,
  lastConnectedAt?: string,
): SshHostEndpoint {
  const raw = typeof host === "string" ? host : "";
  let normalized = raw.trim();
  if (normalized.startsWith("[") && normalized.endsWith("]")) {
    normalized = normalized.slice(1, -1).trim();
  }
  const safePort = Number.isInteger(port) && port > 0 && port <= 65535 ? port : 22;
  return {
    id: `legacy-${hostId}`,
    label: "原连接地址",
    host: normalized,
    port: safePort,
    scope: suggestEndpointScope(normalized),
    enabled: true,
    ...(lastConnectedAt ? { lastConnectedAt } : {}),
  };
}

/** 从接口 JSON 提取端点字段；严格合法性检查统一由 normalizeSshEndpoints 完成。 */
export function parseSshEndpointInputs(value: unknown): SshHostEndpointInput[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.map((item) => {
    const raw = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
    const port = typeof raw.port === "number" ? raw.port : Number(raw.port ?? 22);
    return {
      id: typeof raw.id === "string" ? raw.id : undefined,
      label: typeof raw.label === "string" ? raw.label : undefined,
      host: typeof raw.host === "string" ? raw.host : "",
      port,
      scope: raw.scope === "public" ? "public" : raw.scope === "lan" ? "lan" : undefined,
      enabled: raw.enabled !== false,
    };
  });
}

export function normalizeSshEndpoints(
  inputs: SshHostEndpointInput[],
  existing: SshHostEndpoint[] = [],
): SshHostEndpoint[] {
  if (!Array.isArray(inputs) || inputs.length === 0) {
    throw new Error("至少需要配置一个 SSH 连接入口。");
  }
  if (inputs.length > 20) {
    throw new Error("每台主机最多配置 20 个 SSH 连接入口。");
  }

  const existingById = new Map(existing.map((endpoint) => [endpoint.id, endpoint]));
  const usedIds = new Set<string>();
  const seenAddresses = new Set<string>();
  const endpoints = inputs.map((input, index) => {
    const host = normalizeEndpointHost(input.host);
    const port = input.port === undefined ? 22 : input.port;
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`第 ${index + 1} 个入口的 SSH 端口必须在 1 ~ 65535 之间。`);
    }
    const addressKey = `${host.toLowerCase()}:${port}`;
    if (seenAddresses.has(addressKey)) {
      throw new Error(`入口地址 ${formatEndpointHostPort(host, port)} 重复，请只保留一个。`);
    }
    seenAddresses.add(addressKey);

    const previous = input.id ? existingById.get(input.id) : undefined;
    const id = previous?.id ?? randomUUID();
    if (usedIds.has(id)) {
      throw new Error("SSH 入口标识重复，请刷新页面后重试。");
    }
    usedIds.add(id);
    const scope =
      input.scope === "lan" || input.scope === "public" ? input.scope : suggestEndpointScope(host);
    const label = (input.label ?? "").trim().slice(0, 80) || host;

    return {
      id,
      label,
      host,
      port,
      scope,
      enabled: input.enabled !== false,
      ...(previous?.lastConnectedAt ? { lastConnectedAt: previous.lastConnectedAt } : {}),
    } satisfies SshHostEndpoint;
  });

  if (!endpoints.some((endpoint) => endpoint.enabled)) {
    throw new Error("至少需要启用一个 SSH 连接入口。");
  }
  return endpoints;
}

/**
 * 最近成功的入口优先，其余严格保持用户排列顺序。这里只决定尝试顺序，
 * 不会因为之前成功过就跳过校验或固定使用它。
 */
export function orderSshEndpoints(endpoints: SshHostEndpoint[]): SshHostEndpoint[] {
  const enabled = endpoints.filter((endpoint) => endpoint.enabled);
  let stickyId: string | undefined;
  let stickyTime = 0;
  for (const endpoint of enabled) {
    const time = endpoint.lastConnectedAt ? Date.parse(endpoint.lastConnectedAt) : 0;
    if (Number.isFinite(time) && time > stickyTime) {
      stickyTime = time;
      stickyId = endpoint.id;
    }
  }
  if (!stickyId) return enabled;
  return [
    ...enabled.filter((endpoint) => endpoint.id === stickyId),
    ...enabled.filter((endpoint) => endpoint.id !== stickyId),
  ];
}

/** 展示和旧调用只需一个入口时使用；连接尝试仍应使用完整候选列表。 */
export function primarySshEndpoint(endpoints: SshHostEndpoint[]): SshHostEndpoint | undefined {
  return endpoints.find((endpoint) => endpoint.enabled) ?? endpoints[0];
}

export type SshServiceTargetPolicy = {
  /** 指定入口时只返回该入口，不可达也不会改用其他入口。 */
  endpointId?: string;
  /** 不指定时优先局域网；存在局域网入口就不会退回公网。 */
  scope?: SshHostEndpointScope | "any";
};

/**
 * 为直接访问服务选择地址，不保证服务在该地址真正监听或从访问方可达。
 * 默认只在声明的局域网入口内选择；没有局域网入口才使用唯一可用的公网入口。
 */
export function selectServiceEndpoint(
  endpoints: SshHostEndpoint[],
  policy: SshServiceTargetPolicy = {},
): SshHostEndpoint | undefined {
  const enabled = endpoints.filter((endpoint) => endpoint.enabled);
  if (policy.endpointId) return enabled.find((endpoint) => endpoint.id === policy.endpointId);
  if (policy.scope === "any") return primarySshEndpoint(enabled);
  if (policy.scope)
    return primarySshEndpoint(enabled.filter((endpoint) => endpoint.scope === policy.scope));
  const lan = enabled.filter((endpoint) => endpoint.scope === "lan");
  return primarySshEndpoint(lan.length > 0 ? lan : enabled);
}

/** 地址用于展示或拼接 URL/端口时，裸 IPv6 必须加方括号。 */
export function formatEndpointHost(host: string): string {
  return isIP(host) === 6 ? `[${host}]` : host;
}

export function formatEndpointHostPort(host: string, port: number): string {
  return `${formatEndpointHost(host)}:${port}`;
}
