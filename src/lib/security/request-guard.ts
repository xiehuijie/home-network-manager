/**
 * 跨源请求守卫（安全加固计划 Step 8 的纯函数部分）。
 *
 * 只做同步、廉价、无副作用的判断：不读 fs、不用 crypto，输入是已拆好的原始头字符串，
 * 由 proxy.ts（middleware）负责取值与 403 响应。
 */

const MUTATING_METHODS: ReadonlySet<string> = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * 带副作用的 GET 白名单：
 * - /api/ssh/status 每次触发全量 SSH 扇出（src/lib/ssh/monitor.ts）；
 * - /api/ssh/hosts/ 前缀下的 logs 等端点每请求远程读。
 * SameSite=Lax 允许顶层导航携带 Cookie，只管 mutating method 会漏掉这两类。
 */
export const STATE_CHANGING_GET_PREFIXES: readonly string[] = [
  "/api/ssh/status",
  "/api/ssh/hosts/",
];

/**
 * 登录与 MFA 端点豁免：此时请求本就不携带环境凭据（尚未登录），
 * Origin/Sec-Fetch-Site 校验没有可保护的会话，拒绝只会挡住合法用户。
 * 调用方（proxy.ts）在对 /api/* 做守卫之前先跳过这些路径。
 */
export const PUBLIC_GUARD_EXEMPT_PATHS: ReadonlySet<string> = new Set([
  "/api/auth/login",
  "/api/auth/mfa",
]);

export function csrfProtectionEnabled(): boolean {
  // 惰性读取，便于测试翻转；默认开启。
  return process.env.CSRF_PROTECTION_ENABLED?.trim() !== "false";
}

export function isGuarded(pathname: string, method: string): boolean {
  if (!pathname.startsWith("/api/")) {
    return false;
  }
  const upper = method.toUpperCase();
  if (MUTATING_METHODS.has(upper)) {
    return true;
  }
  if (upper === "GET" || upper === "HEAD") {
    return STATE_CHANGING_GET_PREFIXES.some((prefix) => pathname.startsWith(prefix));
  }
  return false;
}

/** 去掉 Host 头里的端口并小写（含方括号 IPv6 与裸 IPv6）。 */
function hostToHostname(host: string): string | null {
  const value = host.trim().toLowerCase();
  if (!value) {
    return null;
  }
  if (value.startsWith("[")) {
    const end = value.indexOf("]");
    return end === -1 ? null : value.slice(1, end) || null;
  }
  const first = value.indexOf(":");
  const last = value.lastIndexOf(":");
  if (first !== -1 && first === last) {
    return value.slice(0, first) || null;
  }
  return value; // 裸 IPv6，无端口可剥
}

function originToHostname(origin: string): string | null {
  try {
    const parsed = new URL(origin);
    return parsed.hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

export type CrossOriginInput = {
  method: string;
  pathname: string;
  host: string | null;
  origin: string | null;
  secFetchSite: string | null;
};

export type CrossOriginVerdict =
  | { allowed: true }
  | { allowed: false; reason: "cross-origin" | "cross-site" };

/**
 * 判定顺序（与计划一致）：
 * 1. 开关关闭 → 放行；
 * 2. 非守卫对象 → 放行；
 * 3. `sec-fetch-site`：same-origin / same-site 放行，cross-site 拒绝；
 *    none 与未知值不做结论，交给下面的 Origin 检查；
 * 4. `origin`：存在则解析出 hostname 与请求 Host 的 hostname 比对；
 * 5. 两者皆无（curl、非浏览器）→ 放行。
 *
 * **为什么只比 hostname、刻意不比端口（有意取舍）**：
 * ③④ 入口的 CDN 侧使用非常规端口，而回源到本站时 Host 是 `x:3000`，
 * 浏览器的 Origin（`https://console.example.com`）与 Host（`console.example.com:3000`）
 * 端口必然不等 —— 严格的“三元组”（scheme+host+port）比对会让全部合法 POST 失败。
 * 代价：同一 hostname 不同端口下的跨源页面（同源策略里它们本是异源）也能带上
 * 环境凭据发起状态变更请求，残余风险由 SameSite=Lax/Strict Cookie 与
 * “真正防线是 scrypt+密码策略+TOTP” 的模型兜底；纯 HTTPS 部署可再收紧。
 */
export function evaluateCrossOriginGuard(input: CrossOriginInput): CrossOriginVerdict {
  if (!csrfProtectionEnabled()) {
    return { allowed: true };
  }
  if (!isGuarded(input.pathname, input.method)) {
    return { allowed: true };
  }

  const secFetchSite = input.secFetchSite?.trim().toLowerCase();
  if (secFetchSite) {
    if (secFetchSite === "same-origin" || secFetchSite === "same-site") {
      return { allowed: true };
    }
    if (secFetchSite === "cross-site") {
      return { allowed: false, reason: "cross-site" };
    }
    // none / 未知值：继续走 Origin 检查
  }

  const origin = input.origin?.trim();
  if (origin) {
    const originHost = originToHostname(origin);
    const requestHost = input.host ? hostToHostname(input.host) : null;
    if (!originHost || !requestHost) {
      // Origin 存在却无法解析，或与 Host 不同源 —— 无法证明合法性，拒绝。
      return { allowed: false, reason: "cross-origin" };
    }
    if (originHost !== requestHost) {
      return { allowed: false, reason: "cross-origin" };
    }
    return { allowed: true };
  }

  // 无 Origin 且 sec-fetch-site 缺失或为 none：非浏览器流量（curl / CLI），放行。
  return { allowed: true };
}
