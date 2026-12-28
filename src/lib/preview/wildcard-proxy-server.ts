import http from "node:http";
import https from "node:https";
import net, { type Socket } from "node:net";
import type { Duplex } from "node:stream";
import tls from "node:tls";

import { getRateLimiter } from "../security/rate-limit";
import { sshHostMonitor } from "../ssh/monitor";

import {
  consumePreviewTicket,
  extractTokenFromHost,
  getPreviewSession,
  matchesPreviewHost,
  PREVIEW_AUTH_COOKIE_NAME,
  PREVIEW_TICKET_QUERY_KEY,
  signPreviewAuthCookie,
  validatePreviewOrigin,
  verifyPreviewAuthCookie,
  type PreviewProxySession,
} from "./proxy-session";

const STRIP_RESPONSE_HEADERS = new Set([
  "x-frame-options",
  "content-security-policy",
  "content-security-policy-report-only",
]);

/** 同一预览会话允许的并发 WebSocket Upgrade 上限（防单会话连接风暴） */
const MAX_WS_UPGRADES_PER_SESSION = 32;

/**
 * 上游防护头处理策略（Step 9.8，按 Sec-Fetch-Dest 分流）：
 * - iframe 嵌入（控制台内嵌预览）→ "rewrite"：剥离上游 XFO/CSP、Set-Cookie 强改
 *   SameSite=None; Secure —— 保住今天的内嵌预览体验；
 * - 顶层/直接访问 → "passthrough"：上游 XFO/CSP/Set-Cookie 原样透传
 *   （仅无条件移除 Domain= 属性，通配子域写不回原域）；
 * - PREVIEW_STRICT_COOKIES=true 时即使是 iframe 也强制 "passthrough"（逃生舱）。
 */
export type UpstreamProtectionMode = "rewrite" | "passthrough";

export function resolveUpstreamProtectionMode(
  secFetchDest: string | string[] | undefined,
  strictCookiesEnv: string | undefined = process.env.PREVIEW_STRICT_COOKIES,
): UpstreamProtectionMode {
  const dest = Array.isArray(secFetchDest) ? secFetchDest[0] : secFetchDest;
  if (/^(1|true|yes)$/i.test((strictCookiesEnv ?? "").trim())) return "passthrough";
  return dest?.trim().toLowerCase() === "iframe" ? "rewrite" : "passthrough";
}

/** 无条件移除 Set-Cookie 的 Domain 属性（泛域名子域下必须，否则浏览器拒写）。 */
export function stripCookieDomainAttribute(cookie: string): string {
  return cookie.replace(/;\s*domain=[^;]*/gi, "");
}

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
 * 【仅 iframe 嵌入路径】重写上游 Set-Cookie：移除 Domain 并补齐 SameSite=None; Secure，
 * 保证子域在控制台 HTTPS iframe 中可正常写入目标服务的登录态 Cookie。
 * 顶层访问路径改用 stripCookieDomainAttribute 原样透传（保留上游自身的 SameSite/Secure 策略）。
 */
export function normalizeUpstreamSetCookie(cookie: string): string {
  let out = stripCookieDomainAttribute(cookie);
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

function renderStatusHtml(title: string, detail: string): string {
  return `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>${title}</title></head>
<body style="font-family:system-ui,-apple-system,sans-serif;background:#0b1120;color:#e2e8f0;margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;">
  <div style="max-width:460px;width:100%;background:rgba(15,23,42,0.92);border:1px solid rgba(148,163,184,0.2);border-radius:20px;padding:24px 28px;box-shadow:0 20px 50px rgba(0,0,0,0.35);">
    <h3 style="margin:0 0 8px;font-size:16px;color:#f8fafc;">${title}</h3>
    <p style="margin:0;font-size:13px;line-height:1.6;color:#94a3b8;">${detail}</p>
  </div>
</body>
</html>`;
}

async function openUpstreamStream(session: PreviewProxySession): Promise<Duplex> {
  if (session.mode === "ssh") {
    if (!session.hostId) {
      throw new Error("SSH 隧道会话缺少主机 ID。");
    }
    const channel = await sshHostMonitor.openTcpStreamOnHost(
      session.hostId,
      session.targetHost,
      session.targetPort,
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

type PreviewGuardOutcome = { token: string; session: PreviewProxySession; peer: string };

/**
 * :3001 是原生 node:http 服务，`req.socket.remoteAddress` 即真实对端 IP（无 XFF 歧义）。
 * 统一执行：peer IP 限流 → token 提取 → 会话存在性 → 子域完整绑定 → Origin 校验 →
 * 一次性票据兑换 / 鉴权 Cookie 校验。任一失败即 recordFailure 计费并写出 429/404/403/401 响应，
 * 返回 null；全部通过返回会话上下文。res 为 null 表示 WebSocket upgrade 路径（无 ServerResponse）。
 */
function guardPreviewRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse | null,
  deny: (status: number, title: string, detail: string, retryAfterSeconds?: number) => void,
): PreviewGuardOutcome | null {
  const peer = req.socket.remoteAddress ?? "unknown";
  const limiter = getRateLimiter();
  const chargeFailure = () => limiter.recordFailure("previewIp", peer);

  const rl = limiter.check("previewIp", peer);
  if (!rl.allowed) {
    deny(
      429,
      "访问过于频繁 (429)",
      "该客户端在预览代理上的失败尝试过多，请稍后再试。",
      rl.retryAfterSeconds,
    );
    return null;
  }

  // 安全决策一律使用真实 Host 头（X-Forwarded-Host 由客户端可控，不参与鉴权判定）
  const hostHeader = req.headers.host ?? "";
  const token = extractTokenFromHost(hostHeader);
  if (!token) {
    chargeFailure();
    deny(404, "无效的内网代理子域", "请从家庭网络控制台内打开受管内网服务面板。");
    return null;
  }

  const session = getPreviewSession(token);
  if (!session) {
    chargeFailure();
    deny(404, "内网代理会话已过期或不存在", "请关闭当前预览窗口后，从控制台重新点击打开。");
    return null;
  }

  if (!matchesPreviewHost(hostHeader, session)) {
    chargeFailure();
    deny(
      403,
      "子域与会话绑定不匹配 (403)",
      "请求 Host 与该预览会话登记的泛域名不完全一致，已拒绝访问。",
    );
    return null;
  }

  // 一次性票据兑换鉴权 Cookie（仅 HTTP 路径；upgrade 请求不应携带票据）
  const reqUrl = new URL(req.url ?? "/", `https://${resolveRequestHost(req) || "localhost"}`);
  const ticket = reqUrl.searchParams.get(PREVIEW_TICKET_QUERY_KEY);

  const method = (req.method ?? "GET").toUpperCase();
  // 只有普通 HTTP 的只读导航才允许父域回退；票据兑换虽走 GET 但会写入 Cookie，同样排除
  const parentFallbackAllowed =
    res !== null && ticket === null && (method === "GET" || method === "HEAD");
  if (!validatePreviewOrigin(req.headers.origin, hostHeader, session, parentFallbackAllowed)) {
    chargeFailure();
    deny(403, "跨源访问被拒绝 (403)", "请求的 Origin 与预览子域不同源，已按安全策略拒绝。");
    return null;
  }

  if (ticket !== null) {
    if (!res) {
      chargeFailure();
      deny(401, "访问票据无效", "WebSocket 升级请求不接受一次性鉴权票据。");
      return null;
    }
    if (!consumePreviewTicket(ticket, token)) {
      chargeFailure();
      deny(401, "访问票据无效或已过期", "一次性鉴权票据已失效，请从控制台重新打开该内网服务。");
      return null;
    }

    let cookieVal: string;
    try {
      cookieVal = signPreviewAuthCookie(token);
    } catch {
      // 会话创建后强密钥才失效（如管理员刚改密）：按未授权处理，让前端回控制台重开
      chargeFailure();
      deny(
        401,
        "预览签名密钥已失效",
        "管理员凭据或 AUTH_SECRET 已变更，请关闭预览窗口后从控制台重新打开。",
      );
      return null;
    }
    reqUrl.searchParams.delete(PREVIEW_TICKET_QUERY_KEY);
    const cleanLocation = `${reqUrl.pathname}${reqUrl.search}` || "/";
    res?.writeHead(302, {
      location: cleanLocation,
      "set-cookie": `${PREVIEW_AUTH_COOKIE_NAME}=${cookieVal}; Path=/; HttpOnly; Secure; SameSite=None; Max-Age=28800`,
      "cache-control": "no-store",
    });
    res?.end();
    return null;
  }

  const cookies = parseCookies(req.headers.cookie);
  if (!verifyPreviewAuthCookie(cookies[PREVIEW_AUTH_COOKIE_NAME], token)) {
    chargeFailure();
    deny(401, "未授权访问 (401)", "该内网代理子域仅允许通过已登录的家庭网络控制台鉴权访问。");
    return null;
  }

  return { token, session, peer };
}

async function handleProxyHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<void> {
  const deny = (status: number, title: string, detail: string, retryAfterSeconds?: number) => {
    const headers: http.OutgoingHttpHeaders = { "content-type": "text/html; charset=utf-8" };
    if (retryAfterSeconds !== undefined) headers["retry-after"] = String(retryAfterSeconds);
    if (!res.headersSent) res.writeHead(status, headers);
    res.end(renderStatusHtml(title, detail));
  };

  const guard = guardPreviewRequest(req, res, deny);
  if (!guard) return;
  const { session } = guard;

  // 打开到目标内网服务的传输通道（SSH 隧道或直连）
  let upstreamStream: Duplex;
  try {
    upstreamStream = await openUpstreamStream(session);
  } catch (err) {
    const detail = err instanceof Error ? err.message : "连接目标服务失败";
    deny(
      502,
      "无法连接到目标内网服务 (502)",
      `经由隧道连接 ${session.scheme}://${session.targetHost}:${session.targetPort} 失败：${detail}`,
    );
    return;
  }

  // iframe 嵌入维持旧的宽松策略；顶层访问原样透传上游 CSP/XFO/Cookie（见 Step 9.8）
  const protection = resolveUpstreamProtectionMode(req.headers["sec-fetch-dest"]);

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
        if (protection === "rewrite" && STRIP_RESPONSE_HEADERS.has(lower)) continue;
        if (lower === "location" && typeof v === "string") {
          outHeaders[k] = normalizeUpstreamLocation(v, session);
          continue;
        }
        if (lower === "set-cookie") {
          const list = Array.isArray(v) ? v : [v];
          outHeaders[k] = list.map((item) =>
            protection === "rewrite"
              ? normalizeUpstreamSetCookie(item)
              : stripCookieDomainAttribute(item),
          );
          continue;
        }
        outHeaders[k] = v;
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
  const rejectUpgrade = (statusLine: string, extraHeaders: string[] = []) => {
    try {
      const tail = [...extraHeaders, "Connection: close", "", ""].join("\r\n");
      clientSocket.write(`HTTP/1.1 ${statusLine}\r\n${tail}`);
    } catch {
      // ignore
    }
    clientSocket.destroy();
  };

  const deny = (status: number, _title: string, _detail: string, retryAfterSeconds?: number) => {
    const reason =
      status === 429
        ? "429 Too Many Requests"
        : status === 401
          ? "401 Unauthorized"
          : status === 403
            ? "403 Forbidden"
            : "404 Not Found";
    rejectUpgrade(
      reason,
      retryAfterSeconds !== undefined ? [`Retry-After: ${retryAfterSeconds}`] : [],
    );
  };

  const guard = guardPreviewRequest(req, null, deny);
  if (!guard) return;
  const { token, session } = guard;

  // 单会话并发 upgrade 上限：握手前计数，socket 关闭时归还
  const wsCounts =
    globalForWildcardProxy.__hncPreviewWsCounts ??
    (globalForWildcardProxy.__hncPreviewWsCounts = new Map<string, number>());
  const active = wsCounts.get(token) ?? 0;
  if (active >= MAX_WS_UPGRADES_PER_SESSION) {
    rejectUpgrade("429 Too Many Requests", ["Retry-After: 5"]);
    return;
  }
  wsCounts.set(token, active + 1);
  let released = false;
  const releaseSlot = () => {
    if (released) return;
    released = true;
    const n = (wsCounts.get(token) ?? 1) - 1;
    if (n <= 0) wsCounts.delete(token);
    else wsCounts.set(token, n);
  };

  let upstreamStream: Duplex;
  try {
    upstreamStream = await openUpstreamStream(session);
  } catch {
    releaseSlot();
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
    releaseSlot();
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
  /** token → 当前活跃的 WebSocket Upgrade 隧道数（HMR 重载时保留） */
  __hncPreviewWsCounts?: Map<string, number>;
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
