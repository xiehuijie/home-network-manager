import { isValidIpOrCidr } from "../net/ip";
import type {
  DefaultSiteMode,
  DefaultSiteSettings,
  IpAccessControl,
  IpAccessMode,
  SslCertificateRecord,
} from "./types";

/**
 * 「仅内网」预设网段（IPv4 + IPv6）。
 * 100.64.0.0/10 为 CGNAT 段，WireGuard/Tailscale 等组网客户端源 IP 落在该段，
 * 与 src/lib/ssh/proxy-hook.ts 的 DEFAULT_HOST_NO_PROXY 对齐。
 * 注意：不含 ::ffff:0:0/96（IPv4 映射地址），否则会放行全部映射的公网 IPv4。
 */
export const LAN_ONLY_CIDRS: readonly string[] = [
  "127.0.0.0/8",
  "10.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "100.64.0.0/10",
  "169.254.0.0/16",
  "::1/128",
  "fc00::/7",
  "fe80::/10",
];

const ACCESS_MODES: readonly IpAccessMode[] = ["off", "lan-only", "allowlist", "denylist"];
const DEFAULT_SITE_MODES: readonly DefaultSiteMode[] = ["built-in", "html", "redirect"];

export const MAX_ACCESS_RULES = 100;
export const MAX_CUSTOM_HTML_LENGTH = 64 * 1024;
export const MAX_REDIRECT_URL_LENGTH = 2048;

function cleanRules(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const rules: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    rules.push(trimmed);
  }
  return rules;
}

/** 读路径容错归一化：非法输入回落默认值，绝不抛错。 */
export function normalizeIpAccessControl(raw: unknown): IpAccessControl {
  const record = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const mode = ACCESS_MODES.includes(record.mode as IpAccessMode)
    ? (record.mode as IpAccessMode)
    : "off";
  const rules = mode === "allowlist" || mode === "denylist" ? cleanRules(record.rules) : [];
  return { mode, rules };
}

/** 写路径严格校验：非法输入 throw 中文错误（API 层转 400）；缺省（未传入）回落 off。 */
export function validateIpAccessControl(raw: unknown): IpAccessControl {
  const record = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const mode = (record.mode === undefined ? "off" : record.mode) as IpAccessMode;
  if (!ACCESS_MODES.includes(mode)) {
    throw new Error("访问控制模式无效。");
  }
  if (mode === "off" || mode === "lan-only") {
    return { mode, rules: [] };
  }
  const rules = cleanRules(record.rules);
  if (rules.length === 0) {
    throw new Error(
      mode === "allowlist" ? "白名单至少需要一条 IP/CIDR。" : "黑名单至少需要一条 IP/CIDR。",
    );
  }
  if (rules.length > MAX_ACCESS_RULES) {
    throw new Error(`IP/CIDR 列表不能超过 ${MAX_ACCESS_RULES} 条。`);
  }
  for (const rule of rules) {
    if (!isValidIpOrCidr(rule)) {
      throw new Error(`IP/CIDR 格式无效：${rule}`);
    }
  }
  return { mode, rules };
}

/**
 * 生成 nginx allow/deny 指令行（HTTP server 级与 stream server 级通用）。
 * off 返回空数组；lan-only/allowlist 为「放行列表 + deny all」；denylist 为「拒绝列表 + allow all」。
 */
export function buildAccessDirectives(ac: IpAccessControl, indent: string): string[] {
  if (ac.mode === "off") return [];
  if (ac.mode === "denylist") {
    return [...ac.rules.map((rule) => `${indent}deny ${rule};`), `${indent}allow all;`];
  }
  const rules = ac.mode === "lan-only" ? LAN_ONLY_CIDRS : ac.rules;
  return [...rules.map((rule) => `${indent}allow ${rule};`), `${indent}deny all;`];
}

/** 读路径容错归一化默认站点设置。 */
export function normalizeDefaultSite(raw: unknown): DefaultSiteSettings {
  const record = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const mode = DEFAULT_SITE_MODES.includes(record.mode as DefaultSiteMode)
    ? (record.mode as DefaultSiteMode)
    : "built-in";
  return {
    enabled: record.enabled !== false,
    mode,
    customHtml: typeof record.customHtml === "string" ? record.customHtml : undefined,
    redirectUrl: typeof record.redirectUrl === "string" ? record.redirectUrl : undefined,
    sslCertId: typeof record.sslCertId === "string" ? record.sslCertId : undefined,
  };
}

/** 与 nginx-builder sanitizeNginxVar 同款字符剥离，杜绝配置注入。 */
function sanitizeDirectiveValue(value: string): string {
  return value.replace(/["'\\;\r\n]/g, "").trim();
}

/**
 * 写路径校验默认站点设置。切换 mode 时保留其它模式的草稿字段（仅校验当前 mode 相关字段），
 * 用户切回时不丢已填内容。
 */
export function validateDefaultSite(
  raw: unknown,
  certificates: SslCertificateRecord[],
): DefaultSiteSettings {
  const record = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const mode = record.mode as DefaultSiteMode;
  if (!DEFAULT_SITE_MODES.includes(mode)) {
    throw new Error("默认站点形态无效。");
  }

  const customHtml = typeof record.customHtml === "string" ? record.customHtml : undefined;
  let redirectUrl = typeof record.redirectUrl === "string" ? record.redirectUrl.trim() : undefined;
  const sslCertId = typeof record.sslCertId === "string" ? record.sslCertId.trim() : undefined;

  if (mode === "html") {
    if (!customHtml || !customHtml.trim()) {
      throw new Error("请填写自定义 HTML 内容。");
    }
    if (customHtml.length > MAX_CUSTOM_HTML_LENGTH) {
      throw new Error("自定义 HTML 不能超过 64KB。");
    }
  }

  if (mode === "redirect") {
    if (!redirectUrl) {
      throw new Error("请填写重定向目标地址。");
    }
    let parsed: URL;
    try {
      parsed = new URL(redirectUrl);
    } catch {
      throw new Error("重定向地址必须是合法的 http/https 绝对 URL。");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("重定向地址必须是合法的 http/https 绝对 URL。");
    }
    // 规范化为百分号编码的 href：原始输入可能含空格等字符，
    // 直接写入 return 301 会产生非法 nginx 指令
    redirectUrl = parsed.href;
    if (redirectUrl.length > MAX_REDIRECT_URL_LENGTH) {
      throw new Error("重定向地址过长。");
    }
    if (sanitizeDirectiveValue(redirectUrl) !== redirectUrl) {
      throw new Error("重定向地址包含非法字符。");
    }
  }

  if (sslCertId && !certificates.some((c) => c.id === sslCertId)) {
    throw new Error("指定的默认证书不存在。");
  }

  return {
    enabled: record.enabled !== false,
    mode,
    customHtml,
    redirectUrl,
    sslCertId: sslCertId || undefined,
  };
}
