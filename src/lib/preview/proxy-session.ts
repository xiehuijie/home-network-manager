import { selectServiceEndpoint } from "../ssh/endpoints";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import { getActiveSessionVersion } from "../auth";

import { getSshHostRecord } from "../ssh/store";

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
  /** 来源的内网服务注册表记录 ID（仅用于会话去重与展示归因） */
  serviceId?: string;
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
  serviceId?: string;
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

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 天无活动自动清理（每次访问滑动刷新）
const TICKET_TTL_MS = 30 * 1000; // 一次性票据 30 秒有效
export const PREVIEW_AUTH_COOKIE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 子域鉴权 Cookie 30 天有效（访问时滑动续期）
export const PREVIEW_AUTH_COOKIE_MAX_AGE_SECONDS = Math.floor(PREVIEW_AUTH_COOKIE_TTL_MS / 1000);

export const PREVIEW_AUTH_COOKIE_NAME = "__hnc_pv_auth";
export const PREVIEW_TICKET_QUERY_KEY = "__hnc_ticket";

const globalForPreview = globalThis as unknown as {
  __hncPreviewSessions?: Map<string, PreviewProxySession>;
  __hncPreviewTickets?: Map<string, PreviewTicketEntry>;
  __hncPreviewHmacSecret?: string;
};

const sessions: Map<string, PreviewProxySession> =
  globalForPreview.__hncPreviewSessions ??
  (globalForPreview.__hncPreviewSessions = new Map<string, PreviewProxySession>());

const tickets: Map<string, PreviewTicketEntry> =
  globalForPreview.__hncPreviewTickets ??
  (globalForPreview.__hncPreviewTickets = new Map<string, PreviewTicketEntry>());

function getHmacSecret(): string {
  if (!globalForPreview.__hncPreviewHmacSecret) {
    const seed = process.env.AUTH_SECRET?.trim();
    globalForPreview.__hncPreviewHmacSecret = seed
      ? createHmac("sha256", "hnc-preview-v2").update(seed).digest("hex")
      : randomBytes(32).toString("hex");
  }
  // 混入管理员 sessionVersion，确保修改密码或恢复备份后立即吊销 30 天预览 Cookie
  return createHmac("sha256", globalForPreview.__hncPreviewHmacSecret)
    .update(getActiveSessionVersion())
    .digest("hex");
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

/** `#`、空白与控制字符会污染泛域名反代用 pathname + search 拼出的 Location 响应头 */
function hasForbiddenPathChar(path: string): boolean {
  if (path.includes("#")) return true;
  for (let index = 0; index < path.length; index += 1) {
    const code = path.charCodeAt(index);
    if (code <= 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function normalizeInitialPath(raw?: string): string {
  const trimmed = (raw ?? "/").trim();
  if (!trimmed) return "/";
  const path = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  if (hasForbiddenPathChar(path)) {
    throw new Error("初始路径不能包含 #、空格或控制字符。");
  }
  return path;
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
  return colonIdx > 0 ? trimmed.slice(0, colonIdx) : trimmed;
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
    targetHost = selectServiceEndpoint(record.endpoints)?.host ?? "127.0.0.1";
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

  const port = Math.floor(Number(input.targetPort));
  if (!isValidPort(port)) {
    throw new Error("目标服务端口无效（必须在 1 ~ 65535 之间）。");
  }

  const targetHost = (input.targetHost ?? "127.0.0.1").trim() || "127.0.0.1";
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
      existing.serviceId === input.serviceId?.trim() &&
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
    const token = `pv-${randomBytes(6).toString("hex")}`;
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
      serviceId: input.serviceId?.trim(),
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
  const exp = nowMs + PREVIEW_AUTH_COOKIE_TTL_MS;
  const payload = `${token.toLowerCase()}.${exp}`;
  const sig = createHmac("sha256", getHmacSecret()).update(payload).digest("hex");
  return `${payload}.${sig}`;
}

/** 构造子域鉴权 Set-Cookie 头（HttpOnly + Secure + SameSite=None，支持 iframe 与新标签页共享） */
export function buildPreviewAuthSetCookieHeader(token: string, nowMs: number = Date.now()): string {
  const cookieVal = signPreviewAuthCookie(token, nowMs);
  return `${PREVIEW_AUTH_COOKIE_NAME}=${cookieVal}; Path=/; HttpOnly; Secure; SameSite=None; Max-Age=${PREVIEW_AUTH_COOKIE_MAX_AGE_SECONDS}`;
}

/** 判断已通过校验的子域 Cookie 是否已过半程、需要滑动续期 */
export function shouldRefreshPreviewAuthCookie(
  cookieValue: string | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (!cookieValue) return false;
  const parts = cookieValue.split(".");
  if (parts.length !== 3) return false;
  const exp = Number(parts[1]);
  if (!Number.isFinite(exp)) return false;
  return exp - nowMs < PREVIEW_AUTH_COOKIE_TTL_MS / 2;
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

  const expectedSig = createHmac("sha256", getHmacSecret())
    .update(`${token}.${expRaw}`)
    .digest("hex");

  const sigBuf = Buffer.from(sig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (sigBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(sigBuf, expectedBuf);
}

/** 从子域 Host（如 pv-a1b2c3d4e5f6.home-net.geek213.cn:3001）提取 token */
export function extractTokenFromHost(rawHost: string | undefined): string | null {
  if (!rawHost) return null;
  const hostname = stripPortFromHost(rawHost);
  const dotIdx = hostname.indexOf(".");
  if (dotIdx <= 0) return null;
  const label = hostname.slice(0, dotIdx);
  if (!/^pv-[a-f0-9]{12}$/.test(label)) return null;
  return label;
}

/**
 * 备份恢复前清空所有活跃的内网 Web 预览会话与一次性票据。
 */
export function clearAllPreviewSessions(): void {
  sessions.clear();
  tickets.clear();
}
