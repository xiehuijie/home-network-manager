import { isIP } from "node:net";

/**
 * Host 分类与双桶键解析（安全加固计划 Step 2）。
 *
 * 设计前提：转发头与 Host 在 ②（直打 Origin）与 ④（CDN 同端口）入口下均可被伪造，
 * 因此任何单一按 IP 的限流都可被绕过或被借刀锁死主人。这里刻意输出**两个桶键**：
 * - `ipKey`：尽力还原的客户端 IP，仅在可信来源成立时给出，否则为 null；
 * - `sharedKey`：**永远非空**的兜底桶。伪造头能造出新 ipKey，但必须继续落在同一个
 *   sharedKey 上，配合全局上限构成最后的防线。
 *
 * 纯函数，只依赖 `Headers`：不读 fs、不用 crypto、不发网络请求。
 */

export type HostClass = "lan-direct" | "cdn" | "reverse-proxy" | "public-direct" | "unknown";

export type TrustSource =
  | "cf-connecting-ip"
  | "eo-connecting-ip"
  | "x-real-ip"
  | "x-forwarded-proto"
  | "xff-first"
  | "xff-last";

type ParsedRule = {
  glob: string;
  sources: TrustSource[];
};

/** 规则集：对外保持不透明，测试可通过 parseTrustRules 的返回值构造预期。 */
export type TrustRules = {
  entries: ParsedRule[];
};

const TRUST_RULES_ENV = "CLIENT_IP_TRUST_RULES";

const CDN_SOURCES: ReadonlySet<TrustSource> = new Set(["cf-connecting-ip", "eo-connecting-ip"]);

const TRUST_SOURCE_VALUES: ReadonlySet<string> = new Set([
  "cf-connecting-ip",
  "eo-connecting-ip",
  "x-real-ip",
  "x-forwarded-proto",
  "xff-first",
  "xff-last",
]);

/**
 * 解析 `CLIENT_IP_TRUST_RULES`。
 * 语法：逗号分隔的 `hostGlob=>source[,source]`。由于规则与多源都用逗号分隔，
 * 解析规则是：每段含 `=>` 即开启新规则，不含 `=>` 的段视为上一条规则的追加源。
 * 非法段（无 `=>`、未知 source、空 glob）静默丢弃（降级为不信任）。
 * 默认空字符串 = 任何转发头都不采信。
 */
export function parseTrustRules(raw: string | null | undefined): TrustRules {
  const entries: ParsedRule[] = [];
  const text = raw?.trim();
  if (!text) {
    return { entries };
  }

  let current: ParsedRule | null = null;
  for (const segment of text.split(",")) {
    const token = segment.trim();
    if (!token) {
      continue;
    }
    const arrow = token.indexOf("=>");
    if (arrow !== -1) {
      const glob = token.slice(0, arrow).trim().toLowerCase();
      const sourceToken = token
        .slice(arrow + 2)
        .trim()
        .toLowerCase();
      if (!glob || !TRUST_SOURCE_VALUES.has(sourceToken)) {
        current = null;
        continue;
      }
      current = { glob, sources: [sourceToken as TrustSource] };
      entries.push(current);
      continue;
    }
    // 无 `=>`：视为上一条规则的追加来源；没有可挂载的规则则丢弃。
    if (current && TRUST_SOURCE_VALUES.has(token.toLowerCase())) {
      current.sources.push(token.toLowerCase() as TrustSource);
    }
  }

  return { entries };
}

let trustRulesCache: { raw: string | undefined; rules: TrustRules } | null = null;

/** 读取环境变量并记忆化；env 值变化时自动重解析（便于测试翻转）。 */
export function getTrustRules(): TrustRules {
  const raw = process.env[TRUST_RULES_ENV];
  if (!trustRulesCache || trustRulesCache.raw !== raw) {
    trustRulesCache = { raw, rules: parseTrustRules(raw) };
  }
  return trustRulesCache.rules;
}

export function resetTrustRulesCache(): void {
  trustRulesCache = null;
}

/** 去掉端口并归一化 Host 头部：返回小写、无端口、无 zone 的 hostname；无法解析返回 null。 */
function stripHostPort(hostHeader: string): string | null {
  const value = hostHeader.trim().toLowerCase();
  if (!value) {
    return null;
  }
  // 带方括号的 IPv6：[::1]:3000 / [fe80::1%eth0]
  if (value.startsWith("[")) {
    const end = value.indexOf("]");
    if (end === -1) {
      return null;
    }
    let inner = value.slice(1, end);
    const zone = inner.indexOf("%");
    if (zone !== -1) {
      inner = inner.slice(0, zone);
    }
    return inner || null;
  }
  const firstColon = value.indexOf(":");
  const lastColon = value.lastIndexOf(":");
  if (firstColon !== -1 && firstColon === lastColon) {
    // host:port —— 端口段是纯数字才剥离
    const port = value.slice(lastColon + 1);
    if (/^\d*$/.test(port)) {
      return value.slice(0, firstColon) || null;
    }
  }
  // 多个冒号视为裸 IPv6（可能带 %zone）
  const zone = value.indexOf("%");
  if (zone !== -1) {
    return value.slice(0, zone) || null;
  }
  return value;
}

function globMatches(glob: string, host: string): boolean {
  if (glob.startsWith("*.")) {
    const suffix = glob.slice(1); // ".example.com"
    return host.endsWith(suffix) && host.length > suffix.length;
  }
  if (glob.endsWith("*")) {
    return host.startsWith(glob.slice(0, -1));
  }
  return host === glob;
}

/** 第一条命中的规则生效。 */
function matchTrustRule(host: string | null, rules: TrustRules): ParsedRule | null {
  if (!host) {
    return null;
  }
  for (const entry of rules.entries) {
    if (globMatches(entry.glob, host)) {
      return entry;
    }
  }
  return null;
}

function isPrivateIpv4(host: string): boolean {
  const parts = host.split(".").map((part) => Number(part));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b] = parts;
  if (a === 10 || a === 127) {
    return true;
  }
  if (a === 172 && b >= 16 && b <= 31) {
    return true;
  }
  if (a === 192 && b === 168) {
    return true;
  }
  return false;
}

function isPrivateIpv6(host: string): boolean {
  if (host === "::1" || host === "0:0:0:0:0:0:0:1") {
    return true;
  }
  // 内嵌 IPv4（::ffff:192.168.1.1 等）：尾段是 IPv4 时按其判断
  const dot = host.lastIndexOf(".");
  if (dot !== -1) {
    const embedded = host.slice(host.lastIndexOf(":") + 1);
    if (isIP(embedded) === 4) {
      return isPrivateIpv4(embedded);
    }
  }
  const firstGroup = host.split(":")[0];
  const head = firstGroup ? Number.parseInt(firstGroup, 16) : 0;
  if (Number.isNaN(head)) {
    return false;
  }
  // fc00::/7 → 首 16 位高 7 位为 1111110
  if ((head & 0xfe00) === 0xfc00) {
    return true;
  }
  // fe80::/10
  if ((head & 0xffc0) === 0xfe80) {
    return true;
  }
  return false;
}

function isPrivateIpLiteral(host: string): boolean {
  const kind = isIP(host);
  if (kind === 4) {
    return isPrivateIpv4(host);
  }
  if (kind === 6) {
    return isPrivateIpv6(host);
  }
  return false;
}

/**
 * 内置分类（与规则 env 无关的结构性事实优先）：
 * 1. localhost / *.localhost / 私网 IP 字面量 → lan-direct（此时绝不因规则而信任转发头）；
 * 2. 命中 CLIENT_IP_TRUST_RULES 规则 → 规则含 cf/eo 源记 cdn，否则记 reverse-proxy；
 * 3. 公网 IP 字面量 → public-direct；
 * 4. 其余 → unknown。
 */
export function classifyHost(hostHeader: string | null, rules: TrustRules): HostClass {
  const host = hostHeader ? stripHostPort(hostHeader) : null;
  if (!host) {
    return "unknown";
  }

  if (host === "localhost" || host.endsWith(".localhost")) {
    return "lan-direct";
  }

  const kind = isIP(host);
  if (kind === 4 || kind === 6) {
    if (isPrivateIpLiteral(host)) {
      return "lan-direct";
    }
  }

  const matched = matchTrustRule(host, rules);
  if (matched) {
    return matched.sources.some((source) => CDN_SOURCES.has(source)) ? "cdn" : "reverse-proxy";
  }

  if (kind === 4 || kind === 6) {
    return "public-direct";
  }
  return "unknown";
}

/** net.isIP 校验；剥 IPv6 方括号与 %zone；非法输入返回 null。 */
export function normalizeIp(raw: string): string | null {
  let value = raw.trim();
  if (!value) {
    return null;
  }
  if (value.startsWith("[")) {
    const end = value.indexOf("]");
    if (end === -1) {
      return null;
    }
    value = value.slice(1, end);
  }
  const zone = value.indexOf("%");
  if (zone !== -1) {
    value = value.slice(0, zone);
  }
  return isIP(value) === 0 ? null : value.toLowerCase();
}

function splitXff(values: readonly string[]): string[] {
  const out: string[] = [];
  for (const value of values) {
    for (const part of value.split(",")) {
      const trimmed = part.trim();
      if (trimmed) {
        out.push(trimmed);
      }
    }
  }
  return out;
}

function ipFromSource(source: TrustSource, headers: Headers): string | null {
  switch (source) {
    case "cf-connecting-ip":
      return normalizeIp(headers.get("cf-connecting-ip") ?? "");
    case "eo-connecting-ip":
      return normalizeIp(headers.get("eo-connecting-ip") ?? "");
    case "x-real-ip":
      return normalizeIp(headers.get("x-real-ip") ?? "");
    case "xff-first": {
      for (const part of splitXff(getForwardedForValues(headers))) {
        const ip = normalizeIp(part);
        if (ip) {
          return ip;
        }
      }
      return null;
    }
    case "xff-last": {
      const parts = splitXff(getForwardedForValues(headers));
      for (let index = parts.length - 1; index >= 0; index -= 1) {
        const ip = normalizeIp(parts[index]);
        if (ip) {
          return ip;
        }
      }
      return null;
    }
    case "x-forwarded-proto":
      // 协议头不含 IP 信息，永远产不出 ipKey。
      return null;
    default:
      return null;
  }
}

function getForwardedForValues(headers: Headers): string[] {
  const value = headers.get("x-forwarded-for");
  return value ? [value] : [];
}

export type BucketKeys = {
  ipKey: string | null;
  sharedKey: string;
  hostClass: HostClass;
};

/**
 * 解析双桶键。
 * - lan-direct / public-direct / unknown：仅当 `x-forwarded-for` 是**单个可解析 IP**
 *   且不存在 x-real-ip / cf-connecting-ip / eo-connecting-ip 时才给出 ipKey。
 *   这依赖 standalone Next 的 `req.headers['x-forwarded-for'] ??= socket.remoteAddress`
 *   （已在 node_modules/next/dist/server/base-server.js:620 验证）注入真实 socket 对端。
 *   多跳 XFF 或任何冲突的转发头 → ipKey = null（不可信，只进共享桶）。
 * - cdn / reverse-proxy：按规则的 source 链取第一个有效值；全部无效 → null。
 */
export function resolveBucketKeys(headers: Headers, rules?: TrustRules): BucketKeys {
  const effectiveRules = rules ?? getTrustRules();
  const hostHeader = headers.get("host");
  const host = hostHeader ? stripHostPort(hostHeader) : null;
  const hostClass = classifyHost(hostHeader, effectiveRules);

  const sharedKey = `shared:${hostClass}:${host ?? "-"}`;

  let ipKey: string | null = null;
  if (hostClass === "cdn" || hostClass === "reverse-proxy") {
    const matched = matchTrustRule(host, effectiveRules);
    if (matched) {
      for (const source of matched.sources) {
        const ip = ipFromSource(source, headers);
        if (ip) {
          ipKey = ip;
          break;
        }
      }
    }
  } else {
    const conflicting =
      headers.get("x-real-ip") !== null ||
      headers.get("cf-connecting-ip") !== null ||
      headers.get("eo-connecting-ip") !== null;
    if (!conflicting) {
      const xffValues = getForwardedForValues(headers);
      // “单个可解析 IP”：整个头里只允许出现一段地址；多跳（含逗号）即视为不可信。
      const hops = xffValues.some((value) => value.includes(",")) ? [] : xffValues;
      if (hops.length === 1) {
        ipKey = normalizeIp(hops[0]);
      }
    }
  }

  return { ipKey, sharedKey, hostClass };
}
