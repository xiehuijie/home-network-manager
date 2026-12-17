import type { MeshEndpointType, MeshParsedEndpoint } from "./types";

function isValidIpv4(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4) return false;
  return parts.every((part) => {
    if (!/^\d{1,3}$/.test(part)) return false;
    if (part.length > 1 && part.startsWith("0")) return false;
    const n = Number(part);
    return n >= 0 && n <= 255;
  });
}

function isValidIpv6(host: string): boolean {
  if (!host || !host.includes(":")) return false;
  // 禁止出现多于一个 "::"
  const doubleColonParts = host.split("::");
  if (doubleColonParts.length > 2) return false;

  const left = doubleColonParts[0] ? doubleColonParts[0].split(":") : [];
  const right =
    doubleColonParts.length === 2 && doubleColonParts[1] ? doubleColonParts[1].split(":") : [];

  // 支持尾部 IPv4 映射形式（如 ::ffff:192.0.2.1）
  let ipv4Tail = false;
  if (right.length > 0 && right[right.length - 1]?.includes(".")) {
    if (!isValidIpv4(right[right.length - 1]!)) return false;
    right.pop();
    ipv4Tail = true;
  } else if (doubleColonParts.length === 1 && left[left.length - 1]?.includes(".")) {
    if (!isValidIpv4(left[left.length - 1]!)) return false;
    left.pop();
    ipv4Tail = true;
  }

  const hexGroupRe = /^[0-9a-fA-F]{1,4}$/;
  if (!left.every((g) => hexGroupRe.test(g))) return false;
  if (!right.every((g) => hexGroupRe.test(g))) return false;

  const groupCount = left.length + right.length + (ipv4Tail ? 2 : 0);
  if (doubleColonParts.length === 2) {
    return groupCount < 8;
  }
  return groupCount === 8;
}

function isValidDomain(host: string): boolean {
  if (!host || host.length > 253) return false;
  if (host.startsWith(".") || host.endsWith(".")) return false;
  const labels = host.split(".");
  if (labels.length < 2) return false;
  // TLD 不能全为数字
  if (/^\d+$/.test(labels[labels.length - 1]!)) return false;
  const labelRe = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;
  return labels.every((label) => labelRe.test(label));
}

function parsePort(rawPort: string): number {
  if (!/^\d{1,5}$/.test(rawPort)) {
    throw new Error(`端口号「${rawPort}」无效，须为 1~65535 的整数。`);
  }
  const n = Number(rawPort);
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    throw new Error(`端口号「${rawPort}」超出范围（1~65535）。`);
  }
  return n;
}

/**
 * 解析并校验 WireGuard 公网接入地址（Endpoint）：
 * - 支持纯 IPv4（`1.2.3.4`）、IPv4:端口（`1.2.3.4:51820`）
 * - 支持纯 IPv6（`2409:8a28::1`）、方括号 IPv6（`[2409:8a28::1]`）、`[IPv6]:端口`
 * - 支持域名（`ddns.example.com`）与 `域名:端口`
 * - 若格式非法则抛出带中文说明的 Error；若为空则返回 null。
 */
export function parseMeshEndpoint(raw: string): MeshParsedEndpoint | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (/\s/.test(trimmed)) {
    throw new Error("地址中不能包含空格或换行符。");
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    throw new Error("请仅填写 IP 地址或域名，不要包含 http:// 等协议前缀。");
  }

  // 1. 方括号包裹的 IPv6：[2409::1] 或 [2409::1]:51820
  if (trimmed.startsWith("[")) {
    const closeIdx = trimmed.indexOf("]");
    if (closeIdx === -1) {
      throw new Error("IPv6 地址缺少闭合方括号 `]`。");
    }
    const inner = trimmed.slice(1, closeIdx);
    const rest = trimmed.slice(closeIdx + 1);
    if (!isValidIpv6(inner)) {
      throw new Error(`「${inner}」不是合法的 IPv6 地址。`);
    }
    let port: number | undefined;
    if (rest.length > 0) {
      if (!rest.startsWith(":")) {
        throw new Error("IPv6 方括号后仅支持 `:端口` 格式。");
      }
      port = parsePort(rest.slice(1));
    }
    return { host: inner.toLowerCase(), type: "ipv6", port };
  }

  // 2. 统计冒号数量：>= 2 说明是裸 IPv6 地址
  const colonCount = (trimmed.match(/:/g) ?? []).length;
  if (colonCount >= 2) {
    if (!isValidIpv6(trimmed)) {
      throw new Error(
        `「${trimmed}」不是合法的 IPv6 地址（若需附带端口请使用 [IPv6]:端口 格式）。`,
      );
    }
    return { host: trimmed.toLowerCase(), type: "ipv6" };
  }

  // 3. IPv4 或域名（可能附带单冒号 `:端口`）
  let hostPart = trimmed;
  let port: number | undefined;
  if (colonCount === 1) {
    const idx = trimmed.indexOf(":");
    hostPart = trimmed.slice(0, idx);
    port = parsePort(trimmed.slice(idx + 1));
  }

  if (isValidIpv4(hostPart)) {
    return { host: hostPart, type: "ipv4", port };
  }
  if (isValidDomain(hostPart)) {
    return { host: hostPart.toLowerCase(), type: "domain", port };
  }

  throw new Error(`「${trimmed}」不是有效的 IPv4、IPv6 地址或域名。`);
}

/** 安全尝试解析，不抛异常（供前端实时徽章提示使用） */
export function tryParseMeshEndpoint(
  raw: string,
): { ok: true; value: MeshParsedEndpoint | null } | { ok: false; error: string } {
  try {
    return { ok: true, value: parseMeshEndpoint(raw) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "地址格式无效" };
  }
}

/**
 * 将结构化或原始 Endpoint 格式化为符合 WireGuard 规范（RFC 3986）的 `Endpoint` 字段值：
 * - IPv6 自动加方括号：`[2409:8a28:c10:abd1::925]:51821`
 * - IPv4 / 域名直接拼接：`ddns.example.com:51821`
 */
export function formatWireGuardEndpoint(
  input: string | MeshParsedEndpoint | undefined,
  defaultPort: number,
): string {
  if (!input) return "";
  let parsed: MeshParsedEndpoint | null = null;
  if (typeof input === "string") {
    try {
      parsed = parseMeshEndpoint(input);
    } catch {
      const fallback = input.trim();
      if (!fallback) return "";
      // 兜底：若为裸 IPv6 仍确保加方括号
      if (fallback.includes(":") && !fallback.startsWith("[")) {
        return `[${fallback}]:${defaultPort}`;
      }
      return `${fallback}:${defaultPort}`;
    }
  } else {
    parsed = input;
  }

  if (!parsed) return "";
  const port = parsed.port ?? defaultPort;
  return parsed.type === "ipv6" ? `[${parsed.host}]:${port}` : `${parsed.host}:${port}`;
}

export function endpointTypeLabel(type: MeshEndpointType): string {
  switch (type) {
    case "ipv4":
      return "IPv4";
    case "ipv6":
      return "IPv6";
    case "domain":
      return "域名";
  }
}
