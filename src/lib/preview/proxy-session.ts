import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import { getActiveSigningKey } from "../auth";
import { getSshHostRecord, listSshHostRecords } from "../ssh/store";

export type PreviewProxyMode = "ssh" | "direct";
export type PreviewProxyScheme = "http" | "https";
export type PreviewDeliveryMode = "subdomain" | "direct-lan";

export type PreviewProxySession = {
  /** 符合 DNS 子域标签规范的会话标识（如 pv-a1b2c3d4e5f6） */
  token: string;
  title: string;
  mode: PreviewProxyMode;
  hostId?: string;
  /** 目标节点上的监听地址（SSH 模式下通常为 127.0.0.1） */
  targetHost: string;
  targetPort: number;
  scheme: PreviewProxyScheme;
  /** 初始路径（默认 "/"） */
  initialPath: string;
  /** 绑定的父域名（如 home-net.geek213.cn） */
  parentDomain?: string;
  createdAt: number;
  lastAccessAt: number;
};

export type CreatePreviewSessionInput = {
  title?: string;
  mode: PreviewProxyMode;
  hostId?: string;
  targetHost?: string;
  targetPort: number;
  scheme?: PreviewProxyScheme;
  initialPath?: string;
  parentDomain?: string;
};

export type PreviewAccessContext =
  | {
      deliveryMode: "subdomain";
      proto: "https";
      domain: string;
    }
  | {
      deliveryMode: "direct-lan";
      proto: "http" | "https";
      host: string;
    };

type PreviewTicketEntry = {
  ticket: string;
  token: string;
  expiresAt: number;
};

const SESSION_TTL_MS = 4 * 60 * 60 * 1000; // 4 小时无活动自动清理
const TICKET_TTL_MS = 30 * 1000; // 一次性票据 30 秒有效
const COOKIE_TTL_MS = 8 * 60 * 60 * 1000; // 子域鉴权 Cookie 8 小时有效

export const PREVIEW_AUTH_COOKIE_NAME = "__hnc_pv_auth";
export const PREVIEW_TICKET_QUERY_KEY = "__hnc_ticket";

const globalForPreview = globalThis as unknown as {
  __hncPreviewSessions?: Map<string, PreviewProxySession>;
  __hncPreviewTickets?: Map<string, PreviewTicketEntry>;
  __hncPreviewRandomSecret?: string;
  __hncPreviewRandomSecretWarned?: boolean;
  __hncPreviewSigningKeyCache?: { secret: string | null; derivedAt: number };
};

const sessions: Map<string, PreviewProxySession> =
  globalForPreview.__hncPreviewSessions ??
  (globalForPreview.__hncPreviewSessions = new Map<string, PreviewProxySession>());

const tickets: Map<string, PreviewTicketEntry> =
  globalForPreview.__hncPreviewTickets ??
  (globalForPreview.__hncPreviewTickets = new Map<string, PreviewTicketEntry>());

/**
 * 预览 Cookie HMAC 密钥解析结果缓存窗口。
 * 60s 内复用上一次 getActiveSigningKey() 的派生结果，避免每个子域请求都读一次 auth.json；
 * 代价是「改密 / 2FA 轮换使预览 Cookie 失效」是最终一致（≤60s）而非即时。
 */
const SIGNING_KEY_CACHE_TTL_MS = 60_000;

/**
 * 解析当前应当用于签发/校验预览鉴权 Cookie 的 HMAC 密钥（Step 9.5：废除弱回落）。
 * 优先级：
 *  (a) 显式 `AUTH_SECRET`；
 *  (b) `getActiveSigningKey()` —— 由 auth.json 内存储的 scrypt 哈希（或已强制改密流程约束的
 *      初始口令）与会话版本派生，**绝不直接使用 INITIAL_ADMIN_PASSWORD/ADMIN_PASSWORD 明文**。
 *      注意：这条路径意味着管理员改密或开关 2FA（两者都会轮换 sessionVersion）会连带作废全部
 *      预览子域 Cookie，需要重新从控制台点击打开预览 —— 这是有意设计。
 *  (c) 二者皆不可用：返回 null。签发路径（createSubdomainPreviewSession / signPreviewAuthCookie）
 *      将 fail-closed 抛错；校验路径退回进程内随机密钥（见 getRandomFallbackSecret）。
 */
export function resolvePreviewHmacSecret(): string | null {
  const explicit = process.env.AUTH_SECRET?.trim();
  if (explicit) {
    return createHmac("sha256", "hnc-preview-v2").update(explicit).digest("hex");
  }

  const cached = globalForPreview.__hncPreviewSigningKeyCache;
  if (cached && Date.now() - cached.derivedAt < SIGNING_KEY_CACHE_TTL_MS) {
    return cached.secret;
  }

  let derived: string | null = null;
  try {
    const signingKey = getActiveSigningKey();
    if (signingKey) {
      derived = createHmac("sha256", "hnc-preview-v2").update(signingKey).digest("hex");
    }
  } catch {
    // auth.json 不可读 / 未初始化等异常：按「密钥不可用」处理，签发路径会 fail-closed。
    derived = null;
  }
  globalForPreview.__hncPreviewSigningKeyCache = { secret: derived, derivedAt: Date.now() };
  return derived;
}

/** 签发路径专用：无强密钥时抛带中文提示的错误（fail-closed，代理服务器本身仍正常监听）。 */
function requirePreviewHmacSecret(): string {
  const secret = resolvePreviewHmacSecret();
  if (secret) return secret;
  throw new Error(
    "无法签发预览会话：未配置 AUTH_SECRET，且系统尚未设置管理员密码（无从派生签名密钥）。" +
      "请在环境变量中设置 AUTH_SECRET（或先完成管理员登录改密）后重试。",
  );
}

/**
 * 校验路径专用：强密钥不可用时退回「进程内随机密钥」——
 * 用它永远验不出合法 Cookie（签发早已 fail-closed），等价于全部子域访问被拒，
 * 但避免校验函数抛异常打穿 3001 端口。随机密钥生成时仅告警一次。
 */
function getHmacSecretForVerify(): string {
  const secret = resolvePreviewHmacSecret();
  if (secret) return secret;
  if (!globalForPreview.__hncPreviewRandomSecret) {
    if (!globalForPreview.__hncPreviewRandomSecretWarned) {
      globalForPreview.__hncPreviewRandomSecretWarned = true;
      console.warn(
        "[preview-proxy] WARN: 未配置 AUTH_SECRET 且无法从管理员凭据派生签名密钥，" +
          "预览 Cookie 校验已退回进程内随机密钥（无法签发新会话）。请设置 AUTH_SECRET。",
      );
    }
    globalForPreview.__hncPreviewRandomSecret = randomBytes(32).toString("hex");
  }
  return globalForPreview.__hncPreviewRandomSecret;
}

/** 仅测试使用：清掉密钥派生缓存与随机退回密钥，让 env 变更即时生效。 */
export function __resetPreviewSecretCacheForTests(): void {
  delete globalForPreview.__hncPreviewSigningKeyCache;
  delete globalForPreview.__hncPreviewRandomSecret;
  delete globalForPreview.__hncPreviewRandomSecretWarned;
}

function pruneExpired(): void {
  const now = Date.now();
  for (const [token, session] of sessions) {
    if (now - session.lastAccessAt > SESSION_TTL_MS) {
      sessions.delete(token);
    }
  }
  for (const [ticket, entry] of tickets) {
    if (now > entry.expiresAt) {
      tickets.delete(ticket);
    }
  }
}

function normalizeInitialPath(raw?: string): string {
  const trimmed = (raw ?? "/").trim();
  if (!trimmed) return "/";
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

function isValidPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

function isIpOrLocalhost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (!lower || lower === "localhost" || lower.endsWith(".localhost")) {
    return true;
  }
  // IPv6（带冒号或方括号）
  if (lower.includes(":") || lower.startsWith("[")) {
    return true;
  }
  // IPv4
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(lower)) {
    return true;
  }
  return false;
}

function stripPortFromHost(rawHost: string): string {
  const trimmed = rawHost.trim().toLowerCase();
  if (!trimmed) return "";
  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]");
    return end > 0 ? trimmed.slice(0, end + 1) : trimmed;
  }
  const colonIdx = trimmed.indexOf(":");
  return colonIdx > 0 ? trimmed.slice(0, colonIdx).trim() : trimmed;
}

/* ---------------------------------------------------------------------------
 * Step 9 加固：Origin 校验 / 子域完整绑定 / 目标地址白名单
 * ------------------------------------------------------------------------- */

/**
 * 同源校验（与主应用 proxy.ts 的规则一致：只比较 hostname，忽略端口）。
 * - 无 Origin 头（curl、顶层 GET 导航等）→ 放行；
 * - Origin hostname === 请求 Host hostname → 放行；
 * - Origin 为 "null"（sandbox iframe）或解析失败 → 拒绝。
 *
 * 关于父域回退：预览 Cookie 是 SameSite=None 的，因此任意站点都能带着它向
 * `pv-xxx.<parentDomain>` 发起 POST —— Origin 校验正是为了挡住这一点。
 * 少数浏览器在跨源 iframe 文档加载上会带上控制台自身的 Origin，
 * 为不打断内嵌预览，仅当调用方显式允许（HTTP 的 GET/HEAD，且非 WebSocket 升级、
 * 非一次性票据兑换）时，才接受 Origin 恰好等于该会话 parentDomain 的情况。
 * mutating 方法与升级握手一律不享受该回退：它们本就不该由父域顶点页面驱动。
 */
export function validatePreviewOrigin(
  originHeader: string | string[] | undefined,
  requestHost: string | undefined,
  session?: Pick<PreviewProxySession, "parentDomain"> | null,
  allowParentDomainFallback = false,
): boolean {
  const raw = Array.isArray(originHeader) ? originHeader[0] : originHeader;
  if (!raw || !raw.trim()) return true;
  if (raw.trim().toLowerCase() === "null") return false;
  const hostHostname = stripPortFromHost(requestHost ?? "");
  if (!hostHostname) return false;
  try {
    const originHostname = new URL(raw).hostname.toLowerCase();
    if (originHostname === hostHostname) return true;
    if (!allowParentDomainFallback) return false;
    const parent = session?.parentDomain?.toLowerCase();
    return Boolean(parent && originHostname === parent);
  } catch {
    return false;
  }
}

/**
 * 子域完整绑定（Step 9.3）：不只校验首段 label，
 * 要求「去端口、转小写后的整个 Host」严格等于 `${token}.${session.parentDomain}`，
 * 防止 `pv-<valid-token>.evil.test` 一类的后缀拼接与跨父域会话混淆。
 */
export function matchesPreviewHost(
  rawHost: string | undefined,
  session: Pick<PreviewProxySession, "token" | "parentDomain">,
): boolean {
  if (!session.parentDomain) return false;
  const hostname = stripPortFromHost(rawHost ?? "");
  if (!hostname) return false;
  return hostname === `${session.token.toLowerCase()}.${session.parentDomain.toLowerCase()}`;
}

/**
 * 目标主机字符串归一化：与 stripPortFromHost 不同，含多个冒号的裸 IPv6 字面量
 * （无方括号、无端口）不得被截断，否则 fd12::1 会被误读成 fd12。
 */
function stripTargetHostPort(raw: string): string {
  const t = raw.trim().toLowerCase();
  if (!t) return "";
  if (t.startsWith("[")) {
    const end = t.indexOf("]");
    return end > 0 ? t.slice(0, end + 1) : t;
  }
  const firstColon = t.indexOf(":");
  if (firstColon > 0 && t.indexOf(":", firstColon + 1) === -1) {
    return t.slice(0, firstColon).trim();
  }
  return t;
}

/** 解析 `PREVIEW_TARGET_HOSTS_EXTRA`（逗号分隔主机名白名单，默认空）。纯函数，便于测试。 */
export function parsePreviewTargetExtraHosts(raw: string | undefined): string[] {
  if (!raw) return [];
  return Array.from(
    new Set(
      raw
        .split(",")
        .map((item) => stripTargetHostPort(item))
        .filter((item) => item.length > 0),
    ),
  );
}

/**
 * 判断主机字面量是否属于内网/回环范围：
 * loopback（127/8、::1、localhost、*.localhost）、RFC1918（10/8、172.16/12、192.168/16）、
 * IPv6 ULA（fc00::/7）与 link-local（fe80::/10）。
 */
export function isPrivatePreviewAddressLiteral(rawHost: string): boolean {
  let host = rawHost.trim().toLowerCase();
  if (!host) return false;
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  // 剥离 IPv6 zone id（fe80::1%eth0）
  host = host.split("%")[0] ?? host;
  if (host === "localhost" || host.endsWith(".localhost")) return true;

  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if ([a, b].some((n) => n > 255)) return false;
    if (a === 127) return true; // loopback
    if (a === 10) return true; // RFC1918 10/8
    if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918 172.16/12
    if (a === 192 && b === 168) return true; // RFC1918 192.168/16
    return false;
  }

  if (host.includes(":")) {
    if (host === "::1") return true;
    const firstGroup = Number.parseInt((host.split(":")[0] ?? "").padStart(4, "0"), 16);
    if (Number.isNaN(firstGroup)) return false;
    if ((firstGroup & 0xfe00) === 0xfc00) return true; // fc00::/7（含 fd.. ULA）
    if ((firstGroup & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    return false;
  }

  return false;
}

export type PreviewTargetVerdict = { allowed: boolean; reason?: string };

export type EvaluatePreviewTargetInput = {
  targetHost: string;
  /** PREVIEW_TARGET_HOSTS_EXTRA 解析结果 */
  extraHosts?: string[];
  /** PREVIEW_ALLOW_PUBLIC_TARGETS=true 的显式放开开关 */
  allowPublic?: boolean;
  /** 目标来自主机自身就是 SSH 主机库记录的 host（direct 模式回环替换场景） */
  fromSshHostStore?: boolean;
  /** SSH 主机库中的 host 值集合（可注入以便测试；默认不查询存储） */
  sshStoreHostnames?: string[];
};

/**
 * 上游目标地址白名单判定（Step 9.7），纯函数便于测试。
 * 允许：loopback / RFC1918 / ULA / fe80::/10、SSH 主机库内的 host、
 * PREVIEW_TARGET_HOSTS_EXTRA 列出的主机名；其余（含无法归类的普通域名）默认拒绝。
 * PREVIEW_ALLOW_PUBLIC_TARGETS=true 时放开公网目标。
 *
 * ⚠️ 已知缺口（如实记录）：本判定只针对「字面 IP / 主机名字符串」。这里不做 DNS 解析——
 * 白名单中的主机名（SSH 库 / EXTRA 列表）要到实际建连时才由系统解析，其 A 记录若指向公网 IP，
 * 本层无法拦截；同理 SSH 库记录的 host 本身也可能是公网 IP（视为运维自选的可信资产而放行）。
 * 真正收口需要部署层防火墙（见计划「已知取舍」）。
 */
export function evaluatePreviewTargetHost(input: EvaluatePreviewTargetInput): PreviewTargetVerdict {
  const host = stripTargetHostPort(input.targetHost);
  if (!host) {
    return { allowed: false, reason: "目标主机名为空。" };
  }
  if (isPrivatePreviewAddressLiteral(host)) {
    return { allowed: true };
  }
  const storeNames = (input.sshStoreHostnames ?? []).map((h) => stripTargetHostPort(h));
  if (input.fromSshHostStore || storeNames.includes(host)) {
    return { allowed: true };
  }
  if (input.extraHosts?.includes(host)) {
    return { allowed: true };
  }
  if (input.allowPublic) {
    return { allowed: true };
  }
  return {
    allowed: false,
    reason:
      `目标地址 ${host} 不是内网/回环地址，也不在预览白名单内，已按安全策略拒绝。` +
      "如需放行，请将主机名加入 PREVIEW_TARGET_HOSTS_EXTRA，" +
      "或明确知晓风险后设置 PREVIEW_ALLOW_PUBLIC_TARGETS=true。",
  };
}

/** 读取运行时 env + SSH 主机库并执行白名单判定，不通过则抛中文错误。 */
function assertPreviewTargetAllowed(
  targetHost: string,
  opts: { fromSshHostStore?: boolean },
): void {
  let sshStoreHostnames: string[] = [];
  try {
    sshStoreHostnames = listSshHostRecords().map((record) => record.host);
  } catch {
    // 主机库不可读：不影响内网字面 IP 判定，仅失去库内主机名豁免。
  }
  const verdict = evaluatePreviewTargetHost({
    targetHost,
    extraHosts: parsePreviewTargetExtraHosts(process.env.PREVIEW_TARGET_HOSTS_EXTRA),
    allowPublic: /^(1|true|yes)$/i.test(process.env.PREVIEW_ALLOW_PUBLIC_TARGETS?.trim() ?? ""),
    fromSshHostStore: opts.fromSshHostStore,
    sshStoreHostnames,
  });
  if (!verdict.allowed) {
    throw new Error(verdict.reason ?? "目标地址不在预览允许范围内。");
  }
}

/**
 * 根据当前请求自动判定内网服务预览的投递模式：
 * - 通过 HTTPS + 域名访问（如 https://home-net.geek213.cn）→ 自动启用泛域名子域隧道代理
 * - 通过 IP + 端口或非 HTTPS 访问（如 http://192.168.10.118:3000）→ 内网直连目标服务，无需鉴权与转发
 */
export function detectPreviewAccessContext(request: Request): PreviewAccessContext {
  const url = new URL(request.url);
  const forwardedProto = request.headers
    .get("x-forwarded-proto")
    ?.split(",")[0]
    ?.trim()
    .toLowerCase();
  const proto: "http" | "https" =
    forwardedProto === "https" || (!forwardedProto && url.protocol === "https:") ? "https" : "http";

  const rawHost =
    request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
    request.headers.get("host")?.trim() ||
    url.host;
  const hostname = stripPortFromHost(rawHost);

  if (proto === "https" && hostname && hostname.includes(".") && !isIpOrLocalhost(hostname)) {
    return {
      deliveryMode: "subdomain",
      proto: "https",
      domain: hostname,
    };
  }

  return {
    deliveryMode: "direct-lan",
    proto,
    host: hostname || url.hostname,
  };
}

/**
 * 在内网 IP 直连模式下解析目标服务的真实内网访问地址：
 * 若传入的是 SSH 隧道模式且 targetHost 为本机回环（127.0.0.1/localhost），自动替换为该 SSH 节点的真实内网 IP。
 */
export function resolveDirectLanPreviewUrl(input: CreatePreviewSessionInput): {
  previewUrl: string;
  targetHost: string;
  targetPort: number;
  scheme: PreviewProxyScheme;
} {
  const port = Math.floor(Number(input.targetPort));
  if (!isValidPort(port)) {
    throw new Error("目标服务端口无效（必须在 1 ~ 65535 之间）。");
  }

  const scheme: PreviewProxyScheme = input.scheme === "https" ? "https" : "http";
  const initialPath = normalizeInitialPath(input.initialPath);
  let targetHost = (input.targetHost ?? "127.0.0.1").trim() || "127.0.0.1";

  const isLoopback =
    targetHost === "127.0.0.1" || targetHost.toLowerCase() === "localhost" || targetHost === "::1";

  if (input.mode === "ssh" && isLoopback) {
    const hostId = input.hostId?.trim();
    if (!hostId) {
      throw new Error("缺少目标 SSH 主机标识。");
    }
    const record = getSshHostRecord(hostId);
    if (!record) {
      throw new Error("未找到对应的 SSH 主机记录。");
    }
    targetHost = record.host.trim();
    // 回环目标被替换为主机库记录自身的地址：库内资产视为可信（fromSshHostStore）。
    assertPreviewTargetAllowed(targetHost, { fromSshHostStore: true });
  } else {
    assertPreviewTargetAllowed(targetHost, { fromSshHostStore: false });
  }

  const hostForUrl =
    targetHost.includes(":") && !targetHost.startsWith("[") ? `[${targetHost}]` : targetHost;
  const isDefaultPort = (scheme === "http" && port === 80) || (scheme === "https" && port === 443);
  const portSuffix = isDefaultPort ? "" : `:${port}`;

  return {
    previewUrl: `${scheme}://${hostForUrl}${portSuffix}${initialPath}`,
    targetHost,
    targetPort: port,
    scheme,
  };
}

/**
 * 创建或复用一条泛域名预览代理会话，并签发用于首次跳转鉴权的一次性短期票据。
 */
export function createSubdomainPreviewSession(
  input: CreatePreviewSessionInput & { parentDomain: string },
): {
  session: PreviewProxySession;
  ticket: string;
  subdomainHost: string;
  previewUrl: string;
} {
  pruneExpired();

  // fail-closed：强 HMAC 密钥不可用时拒绝签发新会话（:3001 代理服务本身仍保持监听）。
  requirePreviewHmacSecret();

  const port = Math.floor(Number(input.targetPort));
  if (!isValidPort(port)) {
    throw new Error("目标服务端口无效（必须在 1 ~ 65535 之间）。");
  }

  const targetHost = (input.targetHost ?? "127.0.0.1").trim() || "127.0.0.1";
  assertPreviewTargetAllowed(targetHost, { fromSshHostStore: false });
  const scheme: PreviewProxyScheme = input.scheme === "https" ? "https" : "http";
  const initialPath = normalizeInitialPath(input.initialPath);
  const parentDomain = input.parentDomain.trim().toLowerCase();

  if (input.mode === "ssh" && !input.hostId?.trim()) {
    throw new Error("SSH 隧道转发模式必须指定目标主机 ID。");
  }

  const now = Date.now();
  let session: PreviewProxySession | undefined;

  for (const existing of sessions.values()) {
    if (
      existing.mode === input.mode &&
      existing.hostId === input.hostId &&
      existing.targetHost === targetHost &&
      existing.targetPort === port &&
      existing.scheme === scheme &&
      existing.parentDomain === parentDomain
    ) {
      existing.lastAccessAt = now;
      existing.initialPath = initialPath;
      if (input.title?.trim()) {
        existing.title = input.title.trim();
      }
      session = existing;
      break;
    }
  }

  if (!session) {
    // 96-bit 熵子域 token：`pv-` + 24 个 hex 字符 = 27 字符，
    // 远低于单个 DNS label 的 63 字符上限（完整子域另受 253 字符总长约束，此处无压力）。
    const token = `pv-${randomBytes(12).toString("hex")}`;
    session = {
      token,
      title: input.title?.trim() || `${targetHost}:${port}`,
      mode: input.mode,
      hostId: input.hostId?.trim(),
      targetHost,
      targetPort: port,
      scheme,
      initialPath,
      parentDomain,
      createdAt: now,
      lastAccessAt: now,
    };
    sessions.set(token, session);
  }

  const ticket = issuePreviewTicket(session.token);
  const subdomainHost = `${session.token}.${parentDomain}`;
  const sep = initialPath.includes("?") ? "&" : "?";
  const previewUrl = `https://${subdomainHost}${initialPath}${sep}${PREVIEW_TICKET_QUERY_KEY}=${encodeURIComponent(ticket)}`;

  return {
    session,
    ticket,
    subdomainHost,
    previewUrl,
  };
}

export function getPreviewSession(token: string): PreviewProxySession | null {
  pruneExpired();
  const session = sessions.get(token.toLowerCase());
  if (!session) return null;
  session.lastAccessAt = Date.now();
  return session;
}

export function deletePreviewSession(token: string): void {
  sessions.delete(token.toLowerCase());
}

export function listPreviewSessions(): PreviewProxySession[] {
  pruneExpired();
  return Array.from(sessions.values());
}

/** 签发一次性短期票据（仅可用于指定 token 的子域） */
export function issuePreviewTicket(token: string): string {
  pruneExpired();
  const ticket = randomBytes(24).toString("hex");
  tickets.set(ticket, {
    ticket,
    token: token.toLowerCase(),
    expiresAt: Date.now() + TICKET_TTL_MS,
  });
  return ticket;
}

/** 校验并消费一次性票据（用完即焚，防止重放） */
export function consumePreviewTicket(ticket: string, expectedToken: string): boolean {
  pruneExpired();
  const entry = tickets.get(ticket);
  if (!entry) return false;
  tickets.delete(ticket);
  if (Date.now() > entry.expiresAt) return false;
  return entry.token === expectedToken.toLowerCase();
}

/** 为指定子域 token 签发 HMAC-SHA256 鉴权 Cookie 值 */
export function signPreviewAuthCookie(token: string, nowMs: number = Date.now()): string {
  const secret = requirePreviewHmacSecret();
  const exp = nowMs + COOKIE_TTL_MS;
  const payload = `${token.toLowerCase()}.${exp}`;
  const sig = createHmac("sha256", secret).update(payload).digest("hex");
  return `${payload}.${sig}`;
}

/** 校验子域鉴权 Cookie 值是否合法、未过期且属于当前子域 token */
export function verifyPreviewAuthCookie(
  cookieValue: string | undefined,
  expectedToken: string,
  nowMs: number = Date.now(),
): boolean {
  if (!cookieValue) return false;
  const parts = cookieValue.split(".");
  if (parts.length !== 3) return false;
  const [token, expRaw, sig] = parts;
  if (!token || !expRaw || !sig) return false;
  if (token.toLowerCase() !== expectedToken.toLowerCase()) return false;

  const exp = Number(expRaw);
  if (!Number.isFinite(exp) || nowMs > exp) return false;

  const expectedSig = createHmac("sha256", getHmacSecretForVerify())
    .update(`${token}.${expRaw}`)
    .digest("hex");

  const sigBuf = Buffer.from(sig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (sigBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(sigBuf, expectedBuf);
}

/**
 * 从子域 Host（如 pv-a1b2...f0.home-net.geek213.cn:3001）提取 token。
 * 注意：本函数只做首段格式提取，**必须**与 matchesPreviewHost 的完整 Host 绑定校验配合使用。
 * 过渡期正则同时接受存量 48-bit（12 hex）与新 96-bit（24 hex）token，
 * 让存量会话在其 4 小时 TTL 内自然排水后再收紧为 {24}。
 */
export function extractTokenFromHost(rawHost: string | undefined): string | null {
  if (!rawHost) return null;
  const hostname = stripPortFromHost(rawHost);
  const dotIdx = hostname.indexOf(".");
  if (dotIdx <= 0) return null;
  const label = hostname.slice(0, dotIdx);
  if (!/^pv-[a-f0-9]{12,24}$/.test(label)) return null;
  return label;
}
