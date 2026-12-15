import http from "node:http";
import https from "node:https";
import type { Socket } from "node:net";
import type { Duplex } from "node:stream";
import tls from "node:tls";

import { sshHostMonitor } from "../ssh/monitor";

import type { PreviewProxySession } from "./proxy-session";

const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

const STRIP_RESPONSE_HEADERS = new Set([
  ...HOP_BY_HOP_HEADERS,
  "content-length",
  "content-encoding",
  "x-frame-options",
  "content-security-policy",
  "content-security-policy-report-only",
]);

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

/**
 * 重写上游 3xx Location 响应头，使其停留在同域 `/api/preview/<token>` 前缀下。
 */
export function rewriteLocationHeader(
  location: string,
  basePrefix: string,
  targetOrigin: string,
): string {
  const trimmed = location.trim();
  if (!trimmed) return trimmed;
  if (trimmed.startsWith(`${basePrefix}/`) || trimmed === basePrefix) {
    return trimmed;
  }
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    return `${basePrefix}${trimmed}`;
  }
  if (trimmed.startsWith(targetOrigin)) {
    const rest = trimmed.slice(targetOrigin.length) || "/";
    return `${basePrefix}${rest.startsWith("/") ? rest : `/${rest}`}`;
  }
  // 兼容上游返回 localhost / 127.0.0.1 绝对跳转
  try {
    const parsed = new URL(trimmed);
    const targetUrl = new URL(targetOrigin);
    if (
      (parsed.hostname === "127.0.0.1" ||
        parsed.hostname === "localhost" ||
        parsed.hostname === targetUrl.hostname) &&
      (parsed.port || (parsed.protocol === "https:" ? "443" : "80")) ===
        (targetUrl.port || (targetUrl.protocol === "https:" ? "443" : "80"))
    ) {
      return `${basePrefix}${parsed.pathname}${parsed.search}${parsed.hash}`;
    }
  } catch {
    // 非标准 URL 原样返回
  }
  return trimmed;
}

/**
 * 重写 Set-Cookie：移除 Domain 与 Secure（避免本地 HTTP 访问丢 Cookie），并将 Path 限定到代理前缀。
 */
export function rewriteSetCookieHeader(cookie: string, basePrefix: string): string {
  let rewritten = cookie
    .replace(/;\s*domain=[^;]*/gi, "")
    .replace(/;\s*secure\b/gi, "")
    .replace(/;\s*samesite=none/gi, "; SameSite=Lax");

  if (/;\s*path=/i.test(rewritten)) {
    rewritten = rewritten.replace(/;\s*path=[^;]*/gi, `; Path=${basePrefix}/`);
  } else {
    rewritten = `${rewritten}; Path=${basePrefix}/`;
  }
  return rewritten;
}

/**
 * 为上游 HTML 页面注入：
 * 1. `<base href="/api/preview/<token>/">`
 * 2. 轻量 `fetch` / `XMLHttpRequest` 根路径拦截器（确保 `/save`、`/logs`、`/login` 等接口走同域代理）
 * 3. 重写静态属性 `href="/..."`、`src="/..."`、`action="/..."`
 */
export function rewriteHtmlForPreview(html: string, basePrefix: string): string {
  const escapedPrefix = JSON.stringify(basePrefix);
  const shim = `<base href="${basePrefix}/"><script data-hnc-preview-shim="1">(function(){var P=${escapedPrefix};function rw(u){if(typeof u!=="string")return u;if(u.indexOf(P+"/")===0||u===P)return u;if(u.charAt(0)==="/"&&u.charAt(1)!=="/")return P+u;return u;}var of=window.fetch;if(typeof of==="function"){window.fetch=function(i,n){if(typeof i==="string"){i=rw(i);}else if(i&&typeof i==="object"&&typeof i.url==="string"){try{var parsed=new URL(i.url,location.href);if(parsed.origin===location.origin&&parsed.pathname.indexOf(P+"/")!==0&&parsed.pathname!==P){i=new Request(P+parsed.pathname+parsed.search+parsed.hash,i);}}catch(e){}}return of.call(this,i,n);};}var ox=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u){var args=Array.prototype.slice.call(arguments);if(typeof u==="string"){args[1]=rw(u);}return ox.apply(this,args);};})();</script>`;

  // 重写双引号和单引号的根相对路径属性（跳过 // 协议相对路径与已带前缀路径）
  let out = html.replace(
    /\b(href|src|action)=("\/(?!\/)[^"]*"|'\/(?!\/)[^']*')/gi,
    (full, attr: string, quoted: string) => {
      const quote = quoted[0];
      const inner = quoted.slice(1, -1);
      if (inner.startsWith(`${basePrefix}/`) || inner === basePrefix) {
        return full;
      }
      return `${attr}=${quote}${basePrefix}${inner}${quote}`;
    },
  );

  if (/<head(?:\s[^>]*)?>/i.test(out)) {
    out = out.replace(/<head(?:\s[^>]*)?>/i, (m) => `${m}${shim}`);
  } else {
    out = `${shim}${out}`;
  }
  return out;
}

/** 重写 CSS 中的根相对路径 `url(/...)` */
export function rewriteCssForPreview(css: string, basePrefix: string): string {
  return css.replace(
    /url\(\s*(["']?)(\/(?!\/)[^"')]+)\1\s*\)/gi,
    (full, quote: string, path: string) => {
      if (path.startsWith(`${basePrefix}/`) || path === basePrefix) {
        return full;
      }
      return `url(${quote}${basePrefix}${path}${quote})`;
    },
  );
}

/** 补齐 ssh2 ClientChannel 作为 http.request socket 时可能被调用的兼容方法 */
function ensureSocketCompat(stream: Duplex): Socket {
  const s = stream as unknown as Record<string, unknown>;
  if (typeof s.setNoDelay !== "function") s.setNoDelay = () => stream;
  if (typeof s.setKeepAlive !== "function") s.setKeepAlive = () => stream;
  if (typeof s.setTimeout !== "function") s.setTimeout = () => stream;
  if (typeof s.ref !== "function") s.ref = () => stream;
  if (typeof s.unref !== "function") s.unref = () => stream;
  return stream as unknown as Socket;
}

type UpstreamHttpResult = {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
};

async function executeUpstreamRequest(
  session: PreviewProxySession,
  method: string,
  upstreamPath: string,
  headers: Record<string, string>,
  bodyBuffer?: Buffer,
): Promise<UpstreamHttpResult> {
  let sshSocket: Duplex | null = null;
  if (session.mode === "ssh") {
    if (!session.hostId) {
      throw new Error("SSH 隧道会话缺少主机 ID。");
    }
    const channel = await sshHostMonitor.openTcpStreamOnHost(
      session.hostId,
      session.targetHost,
      session.targetPort,
    );
    sshSocket =
      session.scheme === "https"
        ? tls.connect({
            socket: ensureSocketCompat(channel),
            servername: session.targetHost,
            rejectUnauthorized: false,
          })
        : channel;
  }

  return new Promise<UpstreamHttpResult>((resolve, reject) => {
    const reqModule = session.scheme === "https" ? https : http;
    const reqOptions: https.RequestOptions = {
      hostname: session.targetHost,
      port: session.targetPort,
      path: upstreamPath,
      method,
      headers,
      timeout: 20_000,
      ...(session.scheme === "https" ? { rejectUnauthorized: false } : {}),
      ...(sshSocket
        ? {
            agent: false,
            createConnection: () => ensureSocketCompat(sshSocket),
          }
        : {}),
    };

    const req = reqModule.request(reqOptions, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer | string) => {
        chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
      });
      res.on("end", () => {
        resolve({
          status: res.statusCode ?? 502,
          headers: res.headers,
          body: Buffer.concat(chunks),
        });
      });
      res.on("error", reject);
    });

    req.on("timeout", () => {
      req.destroy(new Error("连接上游服务超时（20s）。"));
    });
    req.on("error", reject);

    if (bodyBuffer && bodyBuffer.length > 0 && method !== "GET" && method !== "HEAD") {
      req.write(bodyBuffer);
    }
    req.end();
  });
}

/**
 * 将前端对 `/api/preview/<token>/...` 的请求经 Node 后端转发至目标服务（支持 SSH 隧道与直连），
 * 并对响应头及 HTML/CSS 做同域路径重写。
 */
export async function forwardPreviewRequest(
  request: Request,
  session: PreviewProxySession,
  slug: string[],
): Promise<Response> {
  const basePrefix = `/api/preview/${session.token}`;
  const reqUrl = new URL(request.url);
  const pathPart = slug.length > 0 ? `/${slug.join("/")}` : "/";
  const upstreamPath = `${pathPart}${reqUrl.search}`;
  const targetOrigin = `${session.scheme}://${session.targetHost}:${session.targetPort}`;

  const forwardHeaders: Record<string, string> = {};
  request.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (
      HOP_BY_HOP_HEADERS.has(lower) ||
      lower === "host" ||
      lower === "accept-encoding" ||
      lower === "content-length" ||
      lower === "origin" ||
      lower === "referer"
    ) {
      return;
    }
    forwardHeaders[key] = value;
  });

  forwardHeaders.host = `${session.targetHost}:${session.targetPort}`;
  forwardHeaders["accept-encoding"] = "identity";

  let bodyBuffer: Buffer | undefined;
  if (request.method !== "GET" && request.method !== "HEAD") {
    const arr = await request.arrayBuffer();
    if (arr.byteLength > 0) {
      bodyBuffer = Buffer.from(arr);
      forwardHeaders["content-length"] = String(bodyBuffer.byteLength);
    }
  }

  let upstream: UpstreamHttpResult;
  try {
    upstream = await executeUpstreamRequest(
      session,
      request.method,
      upstreamPath,
      forwardHeaders,
      bodyBuffer,
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : "无法连接到目标服务";
    const errorHtml = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>服务预览连接失败</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font-family:system-ui,-apple-system,sans-serif;background:#f8fafc;color:#1e293b;padding:24px;box-sizing:border-box}.card{max-width:460px;background:#fff;border:1px solid #e2e8f0;border-radius:16px;padding:24px;box-shadow:0 8px 30px rgba(15,23,42,.06)}h2{margin:0 0 8px;font-size:16px}p{margin:0;font-size:13px;line-height:1.6;color:#64748b}code{display:block;margin-top:12px;padding:10px 12px;background:#f1f5f9;border-radius:10px;font-size:12px;color:#be123c;word-break:break-all}</style></head><body><div class="card"><h2>无法连接到目标 Web 服务</h2><p>Node 后端通过${session.mode === "ssh" ? " SSH 隧道" : "网络直连"}访问 <strong>${targetOrigin}${pathPart}</strong> 失败，请确认目标服务已启动且监听端口正确。</p><code>${msg.replace(/[<>&]/g, "")}</code></div></body></html>`;
    return new Response(errorHtml, {
      status: 502,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }

  const responseHeaders = new Headers();
  for (const [key, rawVal] of Object.entries(upstream.headers)) {
    if (rawVal === undefined) continue;
    const lower = key.toLowerCase();
    if (STRIP_RESPONSE_HEADERS.has(lower)) continue;

    if (lower === "location") {
      const loc = Array.isArray(rawVal) ? rawVal[0] : rawVal;
      if (loc) {
        responseHeaders.set("location", rewriteLocationHeader(loc, basePrefix, targetOrigin));
      }
      continue;
    }

    if (lower === "set-cookie") {
      const cookies = Array.isArray(rawVal) ? rawVal : [rawVal];
      for (const c of cookies) {
        responseHeaders.append("set-cookie", rewriteSetCookieHeader(c, basePrefix));
      }
      continue;
    }

    if (Array.isArray(rawVal)) {
      for (const v of rawVal) responseHeaders.append(key, v);
    } else {
      responseHeaders.set(key, rawVal);
    }
  }

  if (NULL_BODY_STATUSES.has(upstream.status) || request.method === "HEAD") {
    return new Response(null, { status: upstream.status, headers: responseHeaders });
  }

  const contentType = String(upstream.headers["content-type"] ?? "").toLowerCase();
  if (contentType.includes("text/html")) {
    const rewrittenHtml = rewriteHtmlForPreview(upstream.body.toString("utf8"), basePrefix);
    return new Response(rewrittenHtml, {
      status: upstream.status,
      headers: responseHeaders,
    });
  }

  if (contentType.includes("text/css")) {
    const rewrittenCss = rewriteCssForPreview(upstream.body.toString("utf8"), basePrefix);
    return new Response(rewrittenCss, {
      status: upstream.status,
      headers: responseHeaders,
    });
  }

  return new Response(new Uint8Array(upstream.body), {
    status: upstream.status,
    headers: responseHeaders,
  });
}
