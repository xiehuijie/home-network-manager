import http from "node:http";
import https from "node:https";
import net, { type Socket } from "node:net";
import type { Duplex } from "node:stream";
import tls from "node:tls";

import { csrfProtectionEnabled } from "../security/request-guard";
import { getRateLimiter } from "../security/rate-limit";
import { sshExecutor } from "../ssh/executor";

import {
  buildPreviewAuthSetCookieHeader,
  consumePreviewTicket,
  extractTokenFromHost,
  getPreviewSession,
  PREVIEW_AUTH_COOKIE_NAME,
  PREVIEW_TICKET_QUERY_KEY,
  shouldRefreshPreviewAuthCookie,
  verifyPreviewAuthCookie,
  type PreviewProxySession,
} from "./proxy-session";

const STRIP_RESPONSE_HEADERS = new Set([
  "x-frame-options",
  "content-security-policy",
  "content-security-policy-report-only",
]);

function ensureSocketCompat(stream: Duplex): Socket {
  const s = stream as unknown as Record<string, unknown>;
  if (typeof s.setNoDelay !== "function") s.setNoDelay = () => stream;
  if (typeof s.setKeepAlive !== "function") s.setKeepAlive = () => stream;
  if (typeof s.setTimeout !== "function") s.setTimeout = () => stream;
  if (typeof s.ref !== "function") s.ref = () => stream;
  if (typeof s.unref !== "function") s.unref = () => stream;
  return stream as unknown as Socket;
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const map: Record<string, string> = {};
  if (!cookieHeader) return map;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) map[key] = val;
  }
  return map;
}

/** 透传 Cookie 给上游前移除控制台自身的鉴权 Cookie，避免干扰上游服务 */
function stripProxyAuthCookie(cookieHeader: string | undefined): string | undefined {
  if (!cookieHeader) return undefined;
  const kept = cookieHeader
    .split(";")
    .map((p) => p.trim())
    .filter((p) => p && !p.startsWith(`${PREVIEW_AUTH_COOKIE_NAME}=`));
  return kept.length > 0 ? kept.join("; ") : undefined;
}

/**
 * 重写上游 Set-Cookie：移除 Domain 并补齐 SameSite=None; Secure，
 * 保证子域在控制台 HTTPS iframe 中可正常写入目标服务的登录态 Cookie。
 */
export function normalizeUpstreamSetCookie(cookie: string): string {
  let out = cookie.replace(/;\s*domain=[^;]*/gi, "");
  if (/;\s*samesite=/i.test(out)) {
    out = out.replace(/;\s*samesite=[^;]*/gi, "; SameSite=None");
  } else {
    out = `${out}; SameSite=None`;
  }
  if (!/;\s*secure\b/i.test(out)) {
    out = `${out}; Secure`;
  }
  return out;
}

/** 将上游指向 127.0.0.1/localhost:<port> 的绝对重定向改写为站内相对路径 */
export function normalizeUpstreamLocation(location: string, session: PreviewProxySession): string {
  const trimmed = location.trim();
  if (!trimmed || trimmed.startsWith("/")) return trimmed;
  try {
    const parsed = new URL(trimmed);
    const parsedPort = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
    if (
      (parsed.hostname === "127.0.0.1" ||
        parsed.hostname === "localhost" ||
        parsed.hostname === session.targetHost) &&
      Number(parsedPort) === session.targetPort
    ) {
      return `${parsed.pathname}${parsed.search}${parsed.hash}`;
    }
  } catch {
    // 非标准 URL 原样保留
  }
  return trimmed;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderStatusHtml(title: string, detail: string): string {
  const safeTitle = escapeHtml(title);
  const safeDetail = escapeHtml(detail);
  return `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>${safeTitle}</title></head>
<body style="font-family:system-ui,-apple-system,sans-serif;background:#0b1120;color:#e2e8f0;margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;">
  <div style="max-width:460px;width:100%;background:rgba(15,23,42,0.92);border:1px solid rgba(148,163,184,0.2);border-radius:20px;padding:24px 28px;box-shadow:0 20px 50px rgba(0,0,0,0.35);">
    <h3 style="margin:0 0 8px;font-size:16px;color:#f8fafc;">${safeTitle}</h3>
    <p style="margin:0;font-size:13px;line-height:1.6;color:#94a3b8;">${safeDetail}</p>
  </div>
</body>
</html>`;
}

async function openUpstreamStream(session: PreviewProxySession): Promise<Duplex> {
  if (session.mode === "ssh") {
    if (!session.hostId) {
      throw new Error("SSH 隧道会话缺少主机 ID。");
    }
    const channel = await sshExecutor.openTcpStream(
      session.hostId,
      session.targetHost,
      session.targetPort,
      {
        meta: {
          category: "tunnel",
          kind: "session",
          reason: `内网面板预览 TCP 转发 (${session.title} → ${session.targetHost}:${session.targetPort})`,
          metadata: {
            action: "Web 面板转发",
            target: `${session.targetHost}:${session.targetPort}`,
          },
        },
      },
    );
    if (session.scheme === "https") {
      return tls.connect({
        socket: ensureSocketCompat(channel),
        servername: session.targetHost,
        rejectUnauthorized: false,
      });
    }
    return channel;
  }

  return new Promise<Duplex>((resolve, reject) => {
    const socket =
      session.scheme === "https"
        ? tls.connect({
            host: session.targetHost,
            port: session.targetPort,
            servername: session.targetHost,
            rejectUnauthorized: false,
          })
        : net.connect({
            host: session.targetHost,
            port: session.targetPort,
          });
    socket.once("connect", () => resolve(socket));
    socket.once("error", reject);
  });
}

function resolveRequestHost(req: http.IncomingMessage): string {
  const fwd = req.headers["x-forwarded-host"];
  if (typeof fwd === "string" && fwd.trim()) {
    return fwd.split(",")[0]?.trim() ?? "";
  }
  return req.headers.host ?? "";
}

/** 提取主机名：去掉端口、容忍 IPv6 字面量与完整 URL。 */
function hostnameOnly(value: string): string {
  const withoutScheme = value.includes("://") ? (new URL(value).hostname ?? "") : value;
  if (withoutScheme.startsWith("[")) {
    return withoutScheme.slice(0, withoutScheme.indexOf("]") + 1);
  }
  const idx = withoutScheme.lastIndexOf(":");
  return idx > 0 && !withoutScheme.slice(idx + 1).includes(".")
    ? withoutScheme.slice(0, idx)
    : withoutScheme;
}

const PREVIEW_MUTATING_METHODS: ReadonlySet<string> = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * 预览子域上的跨源写操作判定。
 * :3001 是裸 node:http 服务，不经过 src/proxy.ts 的守卫，因此这里独立比对
 * Origin 与被请求子域的主机名（同源预览应用天然相等），不套用控制台的路径豁免清单。
 * 无 Origin 的顶层导航（新标签页带票据打开）不强判，避免打断正常预览。
 */
export function isCrossOriginPreviewMutation(
  method: string | undefined,
  requestHost: string,
  origin: string | string[] | undefined,
): boolean {
  if (!PREVIEW_MUTATING_METHODS.has((method ?? "GET").toUpperCase())) {
    return false;
  }
  const raw = Array.isArray(origin) ? origin[0] : origin;
  if (!raw) {
    return false;
  }
  const originHost = hostnameOnly(raw);
  if (!originHost) {
    return false;
  }
  return originHost.toLowerCase() !== hostnameOnly(requestHost).toLowerCase();
}

/**
 * :3001 直连对端就是真实 socket 地址（无 XFF 歧义），按它做速率限制，
 * 防止预览端口被当作免限流的暴力破解入口。超限返回 true。
 */
function isPreviewRateLimited(req: http.IncomingMessage): number | null {
  const peer = req.socket.remoteAddress ?? "unknown";
  const verdict = getRateLimiter().check("previewIp", peer);
  return verdict.allowed ? null : verdict.retryAfterSeconds;
}

async function handleProxyHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<void> {
  const rawHost = resolveRequestHost(req);

  const retryAfterSeconds = isPreviewRateLimited(req);
  if (retryAfterSeconds !== null) {
    res.writeHead(429, {
      "content-type": "text/plain; charset=utf-8",
      "retry-after": String(retryAfterSeconds),
    });
    res.end(`预览访问过于频繁，请在 ${retryAfterSeconds} 秒后重试。`);
    return;
  }

  if (
    csrfProtectionEnabled() &&
    isCrossOriginPreviewMutation(req.method, rawHost, req.headers.origin)
  ) {
    res.writeHead(403, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: false, code: "cross_origin", error: "跨站请求已被拒绝。" }));
    return;
  }

  const token = extractTokenFromHost(rawHost);

  if (!token) {
    res.writeHead(404, { "content-type": "text/html; charset=utf-8" });
    res.end(renderStatusHtml("无效的内网代理子域", "请从家庭网络控制台内打开受管内网服务面板。"));
    return;
  }

  const session = getPreviewSession(token);
  if (!session) {
    res.writeHead(404, { "content-type": "text/html; charset=utf-8" });
    res.end(
      renderStatusHtml(
        "内网代理会话已过期或不存在",
        "请关闭当前预览窗口后，从控制台重新点击打开。",
      ),
    );
    return;
  }

  // 解析路径与一次性鉴权票据
  const reqUrl = new URL(req.url ?? "/", `https://${rawHost || "localhost"}`);
  const cookies = parseCookies(req.headers.cookie);
  const existingAuthCookie = cookies[PREVIEW_AUTH_COOKIE_NAME];
  const hasValidCookie = verifyPreviewAuthCookie(existingAuthCookie, token);

  const ticket = reqUrl.searchParams.get(PREVIEW_TICKET_QUERY_KEY);
  if (ticket) {
    const ticketConsumed = consumePreviewTicket(ticket, token);
    if (!ticketConsumed && !hasValidCookie) {
      res.writeHead(401, { "content-type": "text/html; charset=utf-8" });
      res.end(
        renderStatusHtml(
          "访问票据无效或已过期",
          "一次性鉴权票据已失效，请从控制台重新打开该内网服务。",
        ),
      );
      return;
    }

    reqUrl.searchParams.delete(PREVIEW_TICKET_QUERY_KEY);
    const cleanLocation = `${reqUrl.pathname}${reqUrl.search}` || "/";

    res.writeHead(302, {
      location: cleanLocation,
      "set-cookie": buildPreviewAuthSetCookieHeader(token),
      "cache-control": "no-store",
    });
    res.end();
    return;
  }

  // 校验子域鉴权 Cookie
  if (!hasValidCookie) {
    res.writeHead(401, { "content-type": "text/html; charset=utf-8" });
    res.end(
      renderStatusHtml(
        "未授权访问 (401)",
        "该内网代理子域仅允许通过已登录的家庭网络控制台鉴权访问。",
      ),
    );
    return;
  }

  const refreshAuthCookie = shouldRefreshPreviewAuthCookie(existingAuthCookie);

  // 打开到目标内网服务的传输通道（SSH 隧道或直连）
  let upstreamStream: Duplex;
  try {
    upstreamStream = await openUpstreamStream(session);
  } catch (err) {
    const detail = err instanceof Error ? err.message : "连接目标服务失败";
    res.writeHead(502, { "content-type": "text/html; charset=utf-8" });
    res.end(
      renderStatusHtml(
        "无法连接到目标内网服务 (502)",
        `经由隧道连接 ${session.scheme}://${session.targetHost}:${session.targetPort} 失败：${detail}`,
      ),
    );
    return;
  }

  const reqModule = session.scheme === "https" ? https : http;
  const boundSocket = ensureSocketCompat(upstreamStream);
  const agent = new reqModule.Agent({ keepAlive: false });
  (agent as unknown as { createConnection: () => Socket }).createConnection = () => boundSocket;

  const forwardHeaders: http.OutgoingHttpHeaders = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined) continue;
    const lower = k.toLowerCase();
    if (
      lower === "host" ||
      lower === "connection" ||
      lower === "keep-alive" ||
      lower === "proxy-connection" ||
      lower === "transfer-encoding" ||
      lower === "upgrade"
    ) {
      continue;
    }
    if (lower === "cookie") {
      const cleaned = stripProxyAuthCookie(Array.isArray(v) ? v.join("; ") : v);
      if (cleaned) forwardHeaders.cookie = cleaned;
      continue;
    }
    forwardHeaders[k] = v;
  }
  forwardHeaders.host = `${session.targetHost}:${session.targetPort}`;
  forwardHeaders.connection = "close";

  const upstreamReq = reqModule.request(
    {
      hostname: session.targetHost,
      port: session.targetPort,
      path: req.url || "/",
      method: req.method || "GET",
      headers: forwardHeaders,
      agent,
      timeout: 30_000,
      ...(session.scheme === "https" ? { rejectUnauthorized: false } : {}),
    },
    (upstreamRes) => {
      const outHeaders: http.OutgoingHttpHeaders = {};
      for (const [k, v] of Object.entries(upstreamRes.headers)) {
        if (v === undefined) continue;
        const lower = k.toLowerCase();
        if (STRIP_RESPONSE_HEADERS.has(lower)) continue;
        if (lower === "location" && typeof v === "string") {
          outHeaders[k] = normalizeUpstreamLocation(v, session);
          continue;
        }
        if (lower === "set-cookie") {
          const list = Array.isArray(v) ? v : [v];
          outHeaders["set-cookie"] = list.map((item) => normalizeUpstreamSetCookie(item));
          continue;
        }
        outHeaders[k] = v;
      }

      if (refreshAuthCookie) {
        const refreshed = buildPreviewAuthSetCookieHeader(token);
        const existingSetCookie = outHeaders["set-cookie"];
        if (Array.isArray(existingSetCookie)) {
          outHeaders["set-cookie"] = [...existingSetCookie, refreshed];
        } else if (typeof existingSetCookie === "string") {
          outHeaders["set-cookie"] = [existingSetCookie, refreshed];
        } else {
          outHeaders["set-cookie"] = [refreshed];
        }
      }

      res.writeHead(upstreamRes.statusCode ?? 502, outHeaders);
      upstreamRes.pipe(res);
    },
  );

  upstreamReq.on("timeout", () => {
    upstreamReq.destroy(new Error("上游内网服务响应超时"));
  });

  upstreamReq.on("error", (err) => {
    if (!res.headersSent) {
      res.writeHead(502, { "content-type": "text/html; charset=utf-8" });
      res.end(
        renderStatusHtml("代理转发异常 (502)", err.message || "与目标内网服务的连接已中断。"),
      );
    } else {
      res.end();
    }
  });

  req.on("aborted", () => {
    upstreamReq.destroy();
  });

  req.pipe(upstreamReq);
}

/**
 * 原生透明透传 WebSocket Upgrade 请求（支持 Mihomo 实时流量/日志、noVNC、终端类 Web 面板等）。
 */
async function handleProxyUpgrade(
  req: http.IncomingMessage,
  clientSocket: Duplex,
  head: Buffer,
): Promise<void> {
  const rejectUpgrade = (statusLine: string) => {
    try {
      clientSocket.write(`HTTP/1.1 ${statusLine}\r\nConnection: close\r\n\r\n`);
    } catch {
      // ignore
    }
    clientSocket.destroy();
  };

  const rawHost = resolveRequestHost(req);
  if (isPreviewRateLimited(req) !== null) {
    rejectUpgrade("429 Too Many Requests");
    return;
  }
  const token = extractTokenFromHost(rawHost);
  if (!token) {
    rejectUpgrade("404 Not Found");
    return;
  }

  const session = getPreviewSession(token);
  if (!session) {
    rejectUpgrade("404 Not Found");
    return;
  }

  const cookies = parseCookies(req.headers.cookie);
  if (!verifyPreviewAuthCookie(cookies[PREVIEW_AUTH_COOKIE_NAME], token)) {
    rejectUpgrade("401 Unauthorized");
    return;
  }

  let upstreamStream: Duplex;
  try {
    upstreamStream = await openUpstreamStream(session);
  } catch {
    rejectUpgrade("502 Bad Gateway");
    return;
  }

  // 重建原始 HTTP Upgrade 握手请求并直写上游隧道
  const lines: string[] = [`${req.method || "GET"} ${req.url || "/"} HTTP/1.1`];
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    const key = req.rawHeaders[i] ?? "";
    const val = req.rawHeaders[i + 1] ?? "";
    const lower = key.toLowerCase();
    if (lower === "host") continue;
    if (lower === "cookie") {
      const cleaned = stripProxyAuthCookie(val);
      if (cleaned) lines.push(`${key}: ${cleaned}`);
      continue;
    }
    lines.push(`${key}: ${val}`);
  }
  lines.push(`Host: ${session.targetHost}:${session.targetPort}`);
  lines.push("", "");

  upstreamStream.write(lines.join("\r\n"));
  if (head && head.length > 0) {
    upstreamStream.write(head);
  }

  const cleanup = () => {
    if (!clientSocket.destroyed) clientSocket.destroy();
    if (!upstreamStream.destroyed) upstreamStream.destroy();
  };

  clientSocket.on("error", cleanup);
  upstreamStream.on("error", cleanup);
  clientSocket.on("close", cleanup);
  upstreamStream.on("close", cleanup);

  clientSocket.pipe(upstreamStream);
  upstreamStream.pipe(clientSocket);
}

type WildcardProxyServerState = {
  server: http.Server;
  port: number;
  host: string;
  listening: boolean;
  onRequest: (req: http.IncomingMessage, res: http.ServerResponse) => void;
  onUpgrade: (req: http.IncomingMessage, socket: Duplex, head: Buffer) => void;
};

const globalForWildcardProxy = globalThis as unknown as {
  __hncWildcardProxyState?: WildcardProxyServerState;
};

export function getWildcardProxyPort(): number {
  const parsed = Number(process.env.PREVIEW_PROXY_PORT || "3001");
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535 ? parsed : 3001;
}

/**
 * 幂等启动同进程泛域名反向代理服务（默认监听 0.0.0.0:3001）。
 * HMR 重载时复用已有 http.Server 并热替换处理回调，不重复绑定端口。
 */
export function ensureWildcardProxyServerStarted(): {
  port: number;
  host: string;
  listening: boolean;
} {
  const port = getWildcardProxyPort();
  const host = process.env.PREVIEW_PROXY_HOST?.trim() || "0.0.0.0";

  const onRequest = (req: http.IncomingMessage, res: http.ServerResponse) => {
    void handleProxyHttpRequest(req, res).catch((err) => {
      if (!res.headersSent) {
        res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
        res.end(err instanceof Error ? err.message : "Internal proxy error");
      }
    });
  };

  const onUpgrade = (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    void handleProxyUpgrade(req, socket, head).catch(() => {
      socket.destroy();
    });
  };

  const existing = globalForWildcardProxy.__hncWildcardProxyState;
  if (existing) {
    existing.onRequest = onRequest;
    existing.onUpgrade = onUpgrade;
    return { port: existing.port, host: existing.host, listening: existing.listening };
  }

  const state: WildcardProxyServerState = {
    server: null as unknown as http.Server,
    port,
    host,
    listening: false,
    onRequest,
    onUpgrade,
  };

  const server = http.createServer((req, res) => state.onRequest(req, res));
  server.on("upgrade", (req, socket, head) => state.onUpgrade(req, socket, head));
  server.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EADDRINUSE") {
      console.warn(`[preview-proxy] 端口 ${port} 已被占用，跳过重复监听。`);
    } else {
      console.error("[preview-proxy] 泛域名代理服务异常:", err.message);
    }
  });
  server.listen(port, host, () => {
    state.listening = true;
    console.info(`[preview-proxy] 泛域名内网隧道代理已就绪: http://${host}:${port}`);
  });
  server.unref?.();

  state.server = server;
  globalForWildcardProxy.__hncWildcardProxyState = state;
  return { port, host, listening: state.listening };
}
