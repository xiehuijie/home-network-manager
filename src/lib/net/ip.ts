import ipaddr from "ipaddr.js";

/**
 * 基于 ipaddr.js 的严格 RFC 级 IPv4 / IPv6 / CIDR 校验与子网计算工具。
 * 前后端通用（无 Node 专属依赖），替换各模块原本宽松的字符集正则与手写位运算。
 */

export function isValidIpv4(input: string): boolean {
  const trimmed = input.trim();
  if (!trimmed) return false;
  return ipaddr.IPv4.isValidFourPartDecimal(trimmed);
}

export function isValidIpv6(input: string): boolean {
  const trimmed = input.trim();
  if (!trimmed) return false;
  return ipaddr.IPv6.isValid(trimmed);
}

export function isValidIp(input: string): boolean {
  const trimmed = input.trim();
  if (!trimmed) return false;
  return isValidIpv4(trimmed) || isValidIpv6(trimmed);
}

/**
 * 校验 IPv6 链路本地带 scope id（如 `fe80::1%eth0`）或标准 IPv4/IPv6，用于 `/etc/hosts`。
 */
export function isValidHostsIp(input: string): boolean {
  const trimmed = input.trim();
  if (!trimmed) return false;
  const percentIdx = trimmed.indexOf("%");
  if (percentIdx >= 0) {
    const ipPart = trimmed.slice(0, percentIdx);
    const zonePart = trimmed.slice(percentIdx + 1);
    return /^[a-zA-Z0-9._-]{1,32}$/.test(zonePart) && isValidIpv6(ipPart);
  }
  return isValidIp(trimmed);
}

export function isValidIpv4Cidr(input: string): boolean {
  const trimmed = input.trim();
  const slashIdx = trimmed.indexOf("/");
  if (slashIdx <= 0) return false;
  const ipPart = trimmed.slice(0, slashIdx);
  const prefixStr = trimmed.slice(slashIdx + 1);
  if (!/^\d{1,2}$/.test(prefixStr)) return false;
  const prefix = Number(prefixStr);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return false;
  return isValidIpv4(ipPart);
}

export function isValidIpv6Cidr(input: string): boolean {
  const trimmed = input.trim();
  const slashIdx = trimmed.indexOf("/");
  if (slashIdx <= 0) return false;
  const ipPart = trimmed.slice(0, slashIdx);
  const prefixStr = trimmed.slice(slashIdx + 1);
  if (!/^\d{1,3}$/.test(prefixStr)) return false;
  const prefix = Number(prefixStr);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 128) return false;
  return isValidIpv6(ipPart);
}

export function isValidCidr(input: string): boolean {
  return isValidIpv4Cidr(input) || isValidIpv6Cidr(input);
}

export function isValidIpOrCidr(input: string): boolean {
  const trimmed = input.trim();
  if (!trimmed) return false;
  return trimmed.includes("/") ? isValidCidr(trimmed) : isValidIp(trimmed);
}

/**
 * 将 `192.168.10.10/24` 规范化为网络号 CIDR（如 `192.168.10.0/24`）。
 * 若输入不是合法 IPv4 CIDR 则返回 null。
 */
export function computeIpv4NetworkCidr(cidr: string): string | null {
  const trimmed = cidr.trim();
  if (!isValidIpv4Cidr(trimmed)) return null;
  const [ipPart, prefixStr] = trimmed.split("/");
  const prefix = Number(prefixStr);
  const networkAddr = ipaddr.IPv4.networkAddressFromCIDR(`${ipPart}/${prefix}`);
  return `${networkAddr.toString()}/${prefix}`;
}
