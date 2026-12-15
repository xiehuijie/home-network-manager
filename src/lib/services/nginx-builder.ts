import type { ProxyServiceConfig, StreamForwardConfig } from "./types";

export const NGINX_HTTP_CONF_PATH = "/etc/nginx/conf.d/hnc-services.conf";
export const NGINX_STREAM_CONF_PATH = "/etc/nginx/hnc-stream.conf";
export const NGINX_CERT_DIR = "/etc/nginx/hnc-certs";
export const NGINX_HTTP_LOG_PATH = "/var/log/nginx/hnc-http-access.json.log";
export const NGINX_STREAM_LOG_PATH = "/var/log/nginx/hnc-stream-access.json.log";

function sanitizeNginxVar(value: string): string {
  return value.replace(/["'\\;\r\n]/g, "").trim();
}

/**
 * 生成全局统一的 Nginx HTTP(S) 反向代理配置（写入 `/etc/nginx/conf.d/hnc-services.conf`）：
 * - 内置结构化 JSON 访问日志格式 `hnc_json`，自动标记每条请求所属的 `$hnc_service_id` 与 `$hnc_service_name`
 * - 支持多域名、SSL/TLS、强制 HTTPS、HTTP/2、HSTS、WebSocket 透传与自定义指令
 */
export function buildNginxHttpConfig(
  proxies: ProxyServiceConfig[],
  validCertIds: Set<string>,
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
  if (enabledProxies.length === 0) {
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

    // 若启用 SSL 且勾选强制 HTTPS 且监听 443，自动追加 80 -> 443 301 重定向块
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

    if (s.protocol === "tcp" || s.protocol === "both") {
      lines.push(`  # Stream TCP: ${sanitizeNginxVar(s.name)}`);
      lines.push("  server {");
      lines.push(`    listen ${s.listenPort};`);
      lines.push(`    listen [::]:${s.listenPort};`);
      lines.push(`    proxy_pass ${upstream};`);
      lines.push(`    proxy_timeout ${timeout};`);
      lines.push("  }");
    }
    if (s.protocol === "udp" || s.protocol === "both") {
      lines.push(`  # Stream UDP: ${sanitizeNginxVar(s.name)}`);
      lines.push("  server {");
      lines.push(`    listen ${s.listenPort} udp;`);
      lines.push(`    listen [::]:${s.listenPort} udp;`);
      lines.push(`    proxy_pass ${upstream};`);
      lines.push(`    proxy_timeout ${timeout};`);
      lines.push("  }");
    }
  }

  lines.push("}");
  return `${lines.join("\n")}\n`;
}
