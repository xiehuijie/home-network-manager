import { buildAccessDirectives } from "./access-control";
import type {
  DefaultSiteSettings,
  IpAccessControl,
  ProxyServiceConfig,
  StreamForwardConfig,
} from "./types";

export const NGINX_HTTP_CONF_PATH = "/etc/nginx/conf.d/hnc-services.conf";
export const NGINX_STREAM_CONF_PATH = "/etc/nginx/hnc-stream.conf";
export const NGINX_CERT_DIR = "/etc/nginx/hnc-certs";
export const NGINX_HTTP_LOG_PATH = "/var/log/nginx/hnc-http-access.json.log";
export const NGINX_STREAM_LOG_PATH = "/var/log/nginx/hnc-stream-access.json.log";
/** 内置页面（默认页 / 403 页）落地目录，页面内容只走文件下发，不进 conf 文本 */
export const NGINX_PAGES_DIR = "/etc/nginx/hnc-pages";
export const NGINX_DEFAULT_PAGE_PATH = `${NGINX_PAGES_DIR}/hnc-default.html`;
export const NGINX_FORBIDDEN_PAGE_PATH = `${NGINX_PAGES_DIR}/hnc-403.html`;

const OFF_ACCESS_CONTROL: IpAccessControl = { mode: "off", rules: [] };

function sanitizeNginxVar(value: string): string {
  return value.replace(/["'\\;\r\n]/g, "").trim();
}

export type NginxHttpBuildOptions = {
  /** 默认站点设置（IP 访问与未匹配域名的兜底） */
  defaultSite?: DefaultSiteSettings;
  /** 443 默认站点未指定证书时的回退证书（第一张有效证书） */
  fallbackCertId?: string;
};

/**
 * 生成全局统一的 Nginx HTTP(S) 反向代理配置（写入 `/etc/nginx/conf.d/hnc-services.conf`）：
 * - 内置结构化 JSON 访问日志格式 `hnc_json`，自动标记每条请求所属的 `$hnc_service_id` 与 `$hnc_service_name`
 * - 支持多域名、SSL/TLS、强制 HTTPS、HTTP/2、HSTS、WebSocket 透传与自定义指令
 * - 可选默认站点（default_server 兜底 IP 访问与未匹配域名）与每服务 IP 访问控制（allow/deny）
 */
export function buildNginxHttpConfig(
  proxies: ProxyServiceConfig[],
  validCertIds: Set<string>,
  options?: NginxHttpBuildOptions,
): string {
  const lines: string[] = [
    "# Managed by Home Network Console — Global HTTP/HTTPS Reverse Proxy Services",
    "log_format hnc_json escape=json '{'",
    '  \'"ts":"$time_iso8601",\'',
    '  \'"service_id":"$hnc_service_id",\'',
    '  \'"service_name":"$hnc_service_name",\'',
    '  \'"domain":"$host",\'',
    '  \'"client_ip":"$remote_addr",\'',
    '  \'"method":"$request_method",\'',
    '  \'"uri":"$request_uri",\'',
    "  '\"status\":$status,'",
    '  \'"request_time":"$request_time",\'',
    '  \'"upstream_time":"$upstream_response_time",\'',
    "  '\"bytes_sent\":$body_bytes_sent,'",
    "  '\"request_length\":$request_length,'",
    '  \'"ua":"$http_user_agent",\'',
    '  \'"referer":"$http_referer"\'',
    "'}';",
    "",
  ];

  const enabledProxies = proxies.filter((p) => p.enabled && p.domains.length > 0);
  const defaultSite = options?.defaultSite;
  const emitDefaultSite = Boolean(defaultSite?.enabled);

  if (defaultSite?.enabled) {
    // 规范化为百分号编码 href 并剥离危险字符；非法 URL 回落内置默认页，
    // 避免空格等字符产生非法 return 指令（纵深防御，写路径另有校验）
    let redirectUrl = "";
    if (defaultSite.mode === "redirect" && defaultSite.redirectUrl) {
      try {
        redirectUrl = sanitizeNginxVar(new URL(defaultSite.redirectUrl).href);
      } catch {
        redirectUrl = "";
      }
    }
    const hasSslService = enabledProxies.some(
      (p) => p.sslEnabled && p.sslCertId && validCertIds.has(p.sslCertId),
    );
    const defaultCertId =
      defaultSite.sslCertId && validCertIds.has(defaultSite.sslCertId)
        ? defaultSite.sslCertId
        : options?.fallbackCertId;

    const emitDefaultServer = (ssl: boolean) => {
      lines.push("server {");
      if (ssl && defaultCertId) {
        lines.push("  listen 443 ssl default_server;");
        lines.push("  listen [::]:443 ssl default_server;");
        lines.push(`  ssl_certificate ${NGINX_CERT_DIR}/${defaultCertId}/fullchain.pem;`);
        lines.push(`  ssl_certificate_key ${NGINX_CERT_DIR}/${defaultCertId}/privkey.pem;`);
        lines.push("  ssl_protocols TLSv1.2 TLSv1.3;");
      } else {
        lines.push("  listen 80 default_server;");
        lines.push("  listen [::]:80 default_server;");
      }
      lines.push("  server_name _;");
      lines.push('  set $hnc_service_id "default-site";');
      lines.push('  set $hnc_service_name "默认站点";');
      lines.push(`  access_log ${NGINX_HTTP_LOG_PATH} hnc_json;`);
      lines.push(`  root ${NGINX_PAGES_DIR};`);
      lines.push("  location / {");
      if (redirectUrl) {
        // 跳转到配置地址本身，不拼接 $request_uri（语义=「去指定地址」）
        lines.push(`    return 301 ${redirectUrl};`);
      } else {
        lines.push("    try_files /hnc-default.html =404;");
      }
      lines.push("  }");
      lines.push("}");
      lines.push("");
    };

    lines.push("# Default Site: 兜底 IP 访问与未匹配任何服务域名的请求");
    emitDefaultServer(false);
    // 443 兜底仅在存在启用 SSL 的服务且能解析出有效证书时生成；
    // 不加 http2 on（避开 >=1.25.1 版本门槛）与 HSTS。无证书时降级跳过。
    if (hasSslService && defaultCertId && validCertIds.has(defaultCertId)) {
      emitDefaultServer(true);
    }
  }

  if (enabledProxies.length === 0 && !emitDefaultSite) {
    lines.push("# 当前暂无启用的 HTTP/HTTPS 反向代理服务");
    return `${lines.join("\n")}\n`;
  }

  for (const proxy of enabledProxies) {
    const serverNames = proxy.domains
      .map((d) => sanitizeNginxVar(d))
      .filter(Boolean)
      .join(" ");
    if (!serverNames) continue;

    const useSsl = Boolean(
      proxy.sslEnabled && proxy.sslCertId && validCertIds.has(proxy.sslCertId),
    );
    const listenPort = proxy.listenPort || (useSsl ? 443 : 80);
    const safeId = sanitizeNginxVar(proxy.id);
    const safeName = sanitizeNginxVar(proxy.name);
    const upstreamUrl = `${proxy.upstreamScheme}://${sanitizeNginxVar(proxy.upstreamHost)}:${proxy.upstreamPort}`;

    // 若启用 SSL 且勾选强制 HTTPS 且监听 443，自动追加 80 -> 443 301 重定向块。
    // 注意：此块不加 allow/deny —— return 属 rewrite 阶段，先于 access 阶段执行，
    // 加了也不生效；越界客户端在 80 拿到 301、在 443 主块被 403 拦截，内容零泄露。
    if (useSsl && proxy.forceHttps && listenPort === 443) {
      lines.push(`# Service Redirect: ${safeName}`);
      lines.push("server {");
      lines.push("  listen 80;");
      lines.push("  listen [::]:80;");
      lines.push(`  server_name ${serverNames};`);
      lines.push(`  set $hnc_service_id "${safeId}";`);
      lines.push(`  set $hnc_service_name "${safeName}";`);
      lines.push(`  access_log ${NGINX_HTTP_LOG_PATH} hnc_json;`);
      lines.push("  return 301 https://$host$request_uri;");
      lines.push("}");
      lines.push("");
    }

    lines.push(`# Service: ${safeName} (${safeId})`);
    lines.push("server {");
    if (useSsl) {
      lines.push(`  listen ${listenPort} ssl;`);
      lines.push(`  listen [::]:${listenPort} ssl;`);
      if (proxy.http2) {
        lines.push("  http2 on;");
      }
      lines.push(`  ssl_certificate ${NGINX_CERT_DIR}/${proxy.sslCertId}/fullchain.pem;`);
      lines.push(`  ssl_certificate_key ${NGINX_CERT_DIR}/${proxy.sslCertId}/privkey.pem;`);
      lines.push("  ssl_protocols TLSv1.2 TLSv1.3;");
      lines.push("  ssl_session_cache shared:HNC_SSL:10m;");
      lines.push("  ssl_session_timeout 10m;");
      if (proxy.hsts) {
        lines.push(
          '  add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;',
        );
      }
    } else {
      lines.push(`  listen ${listenPort};`);
      lines.push(`  listen [::]:${listenPort};`);
    }

    lines.push(`  server_name ${serverNames};`);
    lines.push(`  set $hnc_service_id "${safeId}";`);
    lines.push(`  set $hnc_service_name "${safeName}";`);
    lines.push(`  access_log ${NGINX_HTTP_LOG_PATH} hnc_json;`);

    // IP 访问控制放 server 级：customNginxConfig 注入在 location / 内，
    // access 模块「当前层有规则则不继承上层」，server 级冲突面最小。
    const accessControl = proxy.accessControl ?? OFF_ACCESS_CONTROL;
    lines.push(...buildAccessDirectives(accessControl, "  "));
    if (accessControl.mode !== "off") {
      lines.push("  error_page 403 /hnc-403.html;");
      lines.push("  location = /hnc-403.html {");
      lines.push(`    root ${NGINX_PAGES_DIR};`);
      lines.push("    internal;");
      lines.push("  }");
    }

    if (proxy.clientMaxBodySize?.trim()) {
      lines.push(`  client_max_body_size ${sanitizeNginxVar(proxy.clientMaxBodySize)};`);
    }

    lines.push("  location / {");
    lines.push(`    proxy_pass ${upstreamUrl};`);
    lines.push("    proxy_set_header Host $http_host;");
    lines.push("    proxy_set_header X-Real-IP $remote_addr;");
    lines.push("    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;");
    lines.push("    proxy_set_header X-Forwarded-Proto $scheme;");
    if (proxy.websocketSupport) {
      lines.push("    proxy_http_version 1.1;");
      lines.push("    proxy_set_header Upgrade $http_upgrade;");
      lines.push('    proxy_set_header Connection "upgrade";');
    }
    if (proxy.upstreamScheme === "https") {
      lines.push("    proxy_ssl_server_name on;");
      lines.push("    proxy_ssl_verify off;");
    }
    if (proxy.customNginxConfig?.trim()) {
      for (const rawLine of proxy.customNginxConfig.split(/\r?\n/)) {
        const trimmed = rawLine.trim();
        if (trimmed) lines.push(`    ${trimmed}`);
      }
    }
    lines.push("  }");
    lines.push("}");
    lines.push("");
  }

  return `${lines.join("\n")}\n`;
}

/**
 * 生成全局统一的 Nginx Stream 四层端口转发配置（写入 `/etc/nginx/hnc-stream.conf`）：
 * - 内置 `hnc_stream_json` JSON 日志格式，按服务 ID/名称记录源 IP、协议、状态、会话时长与双向字节流量
 */
export function buildNginxStreamConfig(streams: StreamForwardConfig[]): string {
  const enabledStreams = streams.filter((s) => s.enabled);
  if (enabledStreams.length === 0) {
    return "# Managed by Home Network Console — No active stream port forwards\n";
  }

  const lines: string[] = [
    "# Managed by Home Network Console — Global TCP/UDP Stream Port Forwards",
    "stream {",
    "  log_format hnc_stream_json escape=json '{'",
    '    \'"ts":"$time_iso8601",\'',
    '    \'"service_id":"$hnc_stream_id",\'',
    '    \'"service_name":"$hnc_stream_name",\'',
    '    \'"client_ip":"$remote_addr",\'',
    '    \'"protocol":"$protocol",\'',
    '    \'"status":"$status",\'',
    '    \'"session_time":"$session_time",\'',
    "    '\"bytes_sent\":$bytes_sent,'",
    "    '\"bytes_received\":$bytes_received,'",
    '    \'"upstream_addr":"$upstream_addr"\'',
    "  '}';",
    "",
  ];

  // 使用 map 根据 $server_port 映射 service_id / service_name（stream 模块无需 set 指令，兼容所有 Nginx 版本）
  lines.push("  map $server_port $hnc_stream_id {");
  lines.push('    default "unknown";');
  for (const s of enabledStreams) {
    lines.push(`    ${s.listenPort} "${sanitizeNginxVar(s.id)}";`);
  }
  lines.push("  }");
  lines.push("  map $server_port $hnc_stream_name {");
  lines.push('    default "unknown";');
  for (const s of enabledStreams) {
    lines.push(`    ${s.listenPort} "${sanitizeNginxVar(s.name)}";`);
  }
  lines.push("  }");
  lines.push(`  access_log ${NGINX_STREAM_LOG_PATH} hnc_stream_json;`);
  lines.push("");

  for (const s of enabledStreams) {
    const upstream = `${sanitizeNginxVar(s.upstreamHost)}:${s.upstreamPort}`;
    const timeout = sanitizeNginxVar(s.proxyTimeout || "300s") || "300s";
    // stream 无 HTTP 响应体：deny 命中即断连（日志 status=403），无 403 页面
    const accessLines = buildAccessDirectives(s.accessControl ?? OFF_ACCESS_CONTROL, "    ");

    if (s.protocol === "tcp" || s.protocol === "both") {
      lines.push(`  # Stream TCP: ${sanitizeNginxVar(s.name)}`);
      lines.push("  server {");
      lines.push(`    listen ${s.listenPort};`);
      lines.push(`    listen [::]:${s.listenPort};`);
      lines.push(...accessLines);
      lines.push(`    proxy_pass ${upstream};`);
      lines.push(`    proxy_timeout ${timeout};`);
      lines.push("  }");
    }
    if (s.protocol === "udp" || s.protocol === "both") {
      lines.push(`  # Stream UDP: ${sanitizeNginxVar(s.name)}`);
      lines.push("  server {");
      lines.push(`    listen ${s.listenPort} udp;`);
      lines.push(`    listen [::]:${s.listenPort} udp;`);
      lines.push(...accessLines);
      lines.push(`    proxy_pass ${upstream};`);
      lines.push(`    proxy_timeout ${timeout};`);
      lines.push("  }");
    }
  }

  lines.push("}");
  return `${lines.join("\n")}\n`;
}
