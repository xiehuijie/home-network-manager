import {
  type ConfigDiffPlan,
  type PlannedFileWrite,
  inspectHostConfigDiff,
  summarizeConfigDiffPlan,
} from "../deploy/config-diff";
import { deployToHosts } from "../deploy/host-deployer";
import { sshExecutor } from "../ssh/executor";
import { getSshHostRecord } from "../ssh/store";

import {
  NGINX_CERT_DIR,
  NGINX_DEFAULT_PAGE_PATH,
  NGINX_FORBIDDEN_PAGE_PATH,
  NGINX_HTTP_CONF_PATH,
  NGINX_HTTP_LOG_PATH,
  NGINX_PAGES_DIR,
  NGINX_STREAM_CONF_PATH,
  NGINX_STREAM_LOG_PATH,
  buildNginxHttpConfig,
  buildNginxStreamConfig,
} from "./nginx-builder";
import { buildDefaultPageHtml, buildForbiddenPageHtml } from "./nginx-pages";
import {
  hasCertFiles,
  readCertFiles,
  readServicesWorkspace,
  saveLogCollectSummary,
  saveNginxNodeCapabilities,
  saveServiceDeployResults,
} from "./store";
import {
  getLogOffset,
  insertHttpAccessLogs,
  insertStreamAccessLogs,
  saveLogOffset,
} from "./traffic-db";
import type {
  HttpAccessLogEntry,
  NginxHostCapability,
  ServiceLogCollectSummary,
  ServiceNodeDeployResult,
  ServicesWorkspaceState,
  StreamAccessLogEntry,
} from "./types";

function toText(val: unknown, fallback = ""): string {
  if (typeof val === "string") return val;
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  return fallback;
}

function parseSecondsToMs(raw: unknown): number {
  const s = toText(raw).trim();
  if (!s || s === "-") return 0;
  // upstream_response_time 可能有逗号分隔多次重试，取最后一段
  const last = s.split(",").at(-1)?.trim() ?? "0";
  const n = Number(last);
  return Number.isFinite(n) ? Math.round(n * 10000) / 10 : 0;
}

/** 解析单条 Nginx HTTP JSON 日志 */
export function parseHttpJsonLogLine(
  line: string,
  hostId: string,
  hostName: string,
): HttpAccessLogEntry | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    const obj = JSON.parse(trimmed) as Record<string, unknown>;
    const parsedTs = Date.parse(toText(obj.ts));
    return {
      ts: Number.isFinite(parsedTs) ? parsedTs : Date.now(),
      hostId,
      hostName,
      serviceId: toText(obj.service_id, "unknown"),
      serviceName: toText(obj.service_name, "unknown"),
      domain: toText(obj.domain),
      clientIp: toText(obj.client_ip),
      method: toText(obj.method),
      uri: toText(obj.uri, "/"),
      status: Number(obj.status ?? 0),
      requestTimeMs: parseSecondsToMs(obj.request_time),
      upstreamTimeMs: parseSecondsToMs(obj.upstream_time),
      bytesSent: Number(obj.bytes_sent ?? 0),
      requestLength: Number(obj.request_length ?? 0),
      userAgent: toText(obj.ua),
      referer: toText(obj.referer),
    };
  } catch {
    return null;
  }
}

/** 解析单条 Nginx Stream JSON 日志 */
export function parseStreamJsonLogLine(
  line: string,
  hostId: string,
  hostName: string,
): StreamAccessLogEntry | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    const obj = JSON.parse(trimmed) as Record<string, unknown>;
    const parsedTs = Date.parse(toText(obj.ts));
    return {
      ts: Number.isFinite(parsedTs) ? parsedTs : Date.now(),
      hostId,
      hostName,
      serviceId: toText(obj.service_id, "unknown"),
      serviceName: toText(obj.service_name, "unknown"),
      clientIp: toText(obj.client_ip),
      protocol: toText(obj.protocol, "TCP"),
      status: toText(obj.status, "200"),
      sessionTimeMs: parseSecondsToMs(obj.session_time),
      bytesSent: Number(obj.bytes_sent ?? 0),
      bytesReceived: Number(obj.bytes_received ?? 0),
      upstreamAddr: toText(obj.upstream_addr),
    };
  } catch {
    return null;
  }
}

/**
 * 预览服务管理（Nginx 反代 / Stream 转发 / SSL 证书）下发前的文件差分。
 */
export async function previewServicesDeployDiff(hostIds?: string[]): Promise<ConfigDiffPlan> {
  const state = readServicesWorkspace();
  const targets = hostIds && hostIds.length > 0 ? hostIds : state.targetHostIds;

  if (targets.length === 0) {
    throw new Error("请先勾选至少一台目标 Nginx 节点主机。");
  }

  const validCertIds = new Set(
    state.certificates.filter((c) => hasCertFiles(c.id)).map((c) => c.id),
  );
  const httpConf = buildNginxHttpConfig(state.proxies, validCertIds, {
    defaultSite: state.defaultSite,
    fallbackCertId: state.certificates.find((c) => validCertIds.has(c.id))?.id,
  });
  const streamConf = buildNginxStreamConfig(state.streams);
  const hasActiveStreams = state.streams.some((s) => s.enabled);

  const planned: PlannedFileWrite[] = [
    {
      path: NGINX_HTTP_CONF_PATH,
      content: httpConf,
      description: `Nginx HTTP 反向代理配置（${state.proxies.length} 条规则）`,
    },
    {
      path: NGINX_STREAM_CONF_PATH,
      content: streamConf,
      description: `Nginx Stream TCP/UDP 转发配置（${state.streams.length} 条规则）`,
    },
    {
      path: NGINX_DEFAULT_PAGE_PATH,
      content: buildDefaultPageHtml(state.defaultSite),
      description: "默认站点页面（IP 访问与未匹配域名的兜底）",
    },
    {
      path: NGINX_FORBIDDEN_PAGE_PATH,
      content: buildForbiddenPageHtml(),
      description: "403 禁止访问友好页（IP 访问控制越界时展示）",
    },
  ];

  if (hasActiveStreams) {
    planned.push({
      path: "/etc/nginx/nginx.conf",
      content: `include ${NGINX_STREAM_CONF_PATH};\n`,
      description: "Nginx 主配置（若尚未引入 Stream 配置则自动追加 include）",
      appendIfMissing: `include ${NGINX_STREAM_CONF_PATH};`,
    });
  }

  for (const cert of state.certificates) {
    const files = readCertFiles(cert.id);
    if (!files) continue;
    const label = cert.domains.join(", ") || cert.id;
    planned.push(
      {
        path: `${NGINX_CERT_DIR}/${cert.id}/fullchain.pem`,
        content: files.certPem,
        description: `SSL 证书链 (${label})`,
      },
      {
        path: `${NGINX_CERT_DIR}/${cert.id}/privkey.pem`,
        content: files.keyPem,
        description: `SSL 私钥 (${label})`,
        sensitive: true,
      },
    );
  }

  const hosts = await Promise.all(
    targets.map((hostId) => {
      const hostName = getSshHostRecord(hostId)?.name ?? hostId;
      return inspectHostConfigDiff(hostId, hostName, planned, {
        category: "services",
        kind: "task",
        reason: `预览 Nginx 服务配置差分 (${hostName})`,
        metadata: { action: "差分比对" },
      });
    }),
  );

  return summarizeConfigDiffPlan(
    "services",
    `服务管理 Nginx 配置差分预览（${targets.length} 台节点）`,
    hosts,
  );
}

/**
 * 将全局统一的 Nginx 反向代理配置、Stream 端口转发配置及全部已签发 SSL 证书
 * 一键并发推送到所有勾选的节点主机，校验 `nginx -t` 并平滑重载生效。
 */
export async function deployServicesToGateways(
  hostIds?: string[],
  onLog?: (chunk: string) => void,
): Promise<ServicesWorkspaceState> {
  const state = readServicesWorkspace();
  const targets = hostIds && hostIds.length > 0 ? hostIds : state.targetHostIds;

  if (targets.length === 0) {
    throw new Error("请先勾选至少一台目标 Nginx 节点主机。");
  }

  const validCertIds = new Set(
    state.certificates.filter((c) => hasCertFiles(c.id)).map((c) => c.id),
  );
  onLog?.(
    `[services] 已生成全局 Nginx 配置（${state.proxies.length} 条反代、${state.streams.length} 条端口转发、${validCertIds.size} 份有效 SSL 证书），准备推送至 ${targets.length} 台节点...\n`,
  );
  const httpConf = buildNginxHttpConfig(state.proxies, validCertIds, {
    defaultSite: state.defaultSite,
    fallbackCertId: state.certificates.find((c) => validCertIds.has(c.id))?.id,
  });
  const streamConf = buildNginxStreamConfig(state.streams);
  const hasActiveStreams = state.streams.some((s) => s.enabled);

  const httpB64 = Buffer.from(httpConf, "utf8").toString("base64");
  const streamB64 = Buffer.from(streamConf, "utf8").toString("base64");
  const defaultPageHtml = buildDefaultPageHtml(state.defaultSite);
  const forbiddenPageHtml = buildForbiddenPageHtml();
  const defaultPageB64 = Buffer.from(defaultPageHtml, "utf8").toString("base64");
  const forbiddenPageB64 = Buffer.from(forbiddenPageHtml, "utf8").toString("base64");

  // 准备需要同步推送的证书文件指令
  const certUploadLines: string[] = [`mkdir -p ${NGINX_CERT_DIR}`, `chmod 750 ${NGINX_CERT_DIR}`];
  for (const cert of state.certificates) {
    const files = readCertFiles(cert.id);
    if (!files) continue;
    const certB64 = Buffer.from(files.certPem, "utf8").toString("base64");
    const keyB64 = Buffer.from(files.keyPem, "utf8").toString("base64");
    certUploadLines.push(
      `mkdir -p ${NGINX_CERT_DIR}/${cert.id}`,
      `printf '%s' '${certB64}' | base64 -d > ${NGINX_CERT_DIR}/${cert.id}/fullchain.pem`,
      `printf '%s' '${keyB64}' | base64 -d > ${NGINX_CERT_DIR}/${cert.id}/privkey.pem`,
      `chmod 644 ${NGINX_CERT_DIR}/${cert.id}/fullchain.pem`,
      `chmod 600 ${NGINX_CERT_DIR}/${cert.id}/privkey.pem`,
    );
  }

  const rootScript = [
    "set -eu",
    "if ! command -v nginx >/dev/null 2>&1; then echo '[ERROR] 目标主机未安装 Nginx，请先在软件管理中安装 Nginx。' >&2; exit 1; fi",
    ...certUploadLines,
    // 内置页面（默认页 / 403 页）恒写，幂等；页面内容只走文件，不进 conf 文本
    `mkdir -p ${NGINX_PAGES_DIR}`,
    `printf '%s' '${defaultPageB64}' | base64 -d > ${NGINX_DEFAULT_PAGE_PATH}`,
    `printf '%s' '${forbiddenPageB64}' | base64 -d > ${NGINX_FORBIDDEN_PAGE_PATH}`,
    `chmod 644 ${NGINX_DEFAULT_PAGE_PATH} ${NGINX_FORBIDDEN_PAGE_PATH}`,
    // 发行版默认站点（Debian/Ubuntu sites-enabled/default 等）自带 default_server，
    // 会与本应用默认站点冲突导致 nginx -t 失败，主动让位
    ...(state.defaultSite.enabled
      ? [
          "for f in /etc/nginx/sites-enabled/default /etc/nginx/conf.d/default.conf; do",
          '  if [ -f "$f" ] && grep -Eq \'listen[^;]*default_server\' "$f" 2>/dev/null; then',
          '    mv "$f" "$f.hnc-disabled"',
          '    echo "[services] 已禁用发行版默认站点 $f（避免 default_server 冲突）"',
          "  fi",
          "done",
        ]
      : []),
    "mkdir -p /etc/nginx/conf.d /var/log/nginx",
    // 覆写前备份，nginx -t 失败时回滚，避免坏配置残留磁盘
    `if [ -f ${NGINX_HTTP_CONF_PATH} ]; then cp -a ${NGINX_HTTP_CONF_PATH} ${NGINX_HTTP_CONF_PATH}.hnc-bak; fi`,
    `if [ -f ${NGINX_STREAM_CONF_PATH} ]; then cp -a ${NGINX_STREAM_CONF_PATH} ${NGINX_STREAM_CONF_PATH}.hnc-bak; fi`,
    `printf '%s' '${httpB64}' | base64 -d > ${NGINX_HTTP_CONF_PATH}`,
    ...(hasActiveStreams
      ? [
          "HAS_STREAM=0",
          "if nginx -V 2>&1 | grep -Eq '(^|[[:space:]])--with-stream([[:space:]]|$)'; then",
          "  HAS_STREAM=1",
          "elif ls /etc/nginx/modules-enabled/*stream*.conf >/dev/null 2>&1 || grep -Eq '^[[:space:]]*load_module[[:space:]]+.*ngx_stream_module\\.so' /etc/nginx/nginx.conf 2>/dev/null; then",
          "  HAS_STREAM=1",
          "fi",
          'if [ "$HAS_STREAM" != "1" ]; then',
          '  echo "[services] 检测到节点缺少 Nginx stream 模块，正在自动安装 libnginx-mod-stream ..."',
          `  if [ -f ${NGINX_STREAM_CONF_PATH} ]; then printf '# Pending libnginx-mod-stream installation\\n' > ${NGINX_STREAM_CONF_PATH}; fi`,
          "  if command -v apt-get >/dev/null 2>&1; then",
          "    DEBIAN_FRONTEND=noninteractive apt-get update -qq",
          "    DEBIAN_FRONTEND=noninteractive apt-get install -y libnginx-mod-stream",
          "  else",
          '    echo "[ERROR] 目标节点缺少 Nginx stream 模块且无法自动安装，请手动安装 ngx_stream_module（如 libnginx-mod-stream）。" >&2',
          // 此退出路径同样已覆写 conf，需回滚避免坏配置残留磁盘
          `    if [ -f ${NGINX_HTTP_CONF_PATH}.hnc-bak ]; then mv -f ${NGINX_HTTP_CONF_PATH}.hnc-bak ${NGINX_HTTP_CONF_PATH}; fi`,
          `    if [ -f ${NGINX_STREAM_CONF_PATH}.hnc-bak ]; then mv -f ${NGINX_STREAM_CONF_PATH}.hnc-bak ${NGINX_STREAM_CONF_PATH}; fi`,
          "    exit 1",
          "  fi",
          "fi",
          "if ! nginx -V 2>&1 | grep -Eq '(^|[[:space:]])--with-stream([[:space:]]|$)'; then",
          "  if ! grep -Eq 'include[[:space:]]+/etc/nginx/modules-enabled/' /etc/nginx/nginx.conf 2>/dev/null && ! grep -Eq '^[[:space:]]*load_module[[:space:]]+.*ngx_stream_module\\.so' /etc/nginx/nginx.conf 2>/dev/null; then",
          "    STREAM_SO=$(ls /usr/lib/nginx/modules/ngx_stream_module.so /usr/lib64/nginx/modules/ngx_stream_module.so 2>/dev/null | head -n1 || true)",
          '    if [ -n "$STREAM_SO" ]; then',
          "      TMP_CONF=$(mktemp)",
          '      printf \'load_module %s;\\n\' "$STREAM_SO" > "$TMP_CONF"',
          '      cat /etc/nginx/nginx.conf >> "$TMP_CONF"',
          '      mv "$TMP_CONF" /etc/nginx/nginx.conf',
          "    fi",
          "  fi",
          "fi",
          `printf '%s' '${streamB64}' | base64 -d > ${NGINX_STREAM_CONF_PATH}`,
          `if ! grep -Fq "include ${NGINX_STREAM_CONF_PATH};" /etc/nginx/nginx.conf; then`,
          `  printf '\\ninclude ${NGINX_STREAM_CONF_PATH};\\n' >> /etc/nginx/nginx.conf`,
          "fi",
        ]
      : [`printf '%s' '${streamB64}' | base64 -d > ${NGINX_STREAM_CONF_PATH}`]),
    "if ! nginx -t; then",
    `  if [ -f ${NGINX_HTTP_CONF_PATH}.hnc-bak ]; then mv -f ${NGINX_HTTP_CONF_PATH}.hnc-bak ${NGINX_HTTP_CONF_PATH}; fi`,
    `  if [ -f ${NGINX_STREAM_CONF_PATH}.hnc-bak ]; then mv -f ${NGINX_STREAM_CONF_PATH}.hnc-bak ${NGINX_STREAM_CONF_PATH}; fi`,
    '  echo "[ERROR] Nginx 配置校验失败，已回滚到上一版配置，未执行重载。" >&2',
    "  exit 1",
    "fi",
    `rm -f ${NGINX_HTTP_CONF_PATH}.hnc-bak ${NGINX_STREAM_CONF_PATH}.hnc-bak`,
    "if systemctl is-active --quiet nginx.service 2>/dev/null; then systemctl reload nginx.service; else systemctl enable --now nginx.service || nginx; fi",
    'echo "[OK] Nginx 配置已校验并重载生效"',
  ].join("\n");

  const results: ServiceNodeDeployResult[] = await deployToHosts(
    targets.map((hostId) => {
      const hostName = getSshHostRecord(hostId)?.name ?? hostId;
      return {
        hostId,
        hostName,
        script: rootScript,
        banner: `=== [${hostName}] 开始推送 Nginx 配置与证书 ===`,
        meta: {
          category: "services" as const,
          kind: "task" as const,
          reason: `下发 Nginx 反代与转发网关配置 (${hostName})`,
          metadata: { action: "配置下发" },
        },
      };
    }),
    { onLog },
  );

  const okCount = results.filter((r) => r.ok).length;
  onLog?.(`\n[services] 下发汇总：成功 ${okCount}/${results.length} 台节点。\n`);
  return saveServiceDeployResults(results, [
    {
      id: "hnc-services.conf",
      label: "HTTP 反向代理配置",
      path: NGINX_HTTP_CONF_PATH,
      language: "nginx",
      content: httpConf,
    },
    {
      id: "hnc-stream.conf",
      label: "TCP/UDP 端口转发配置",
      path: NGINX_STREAM_CONF_PATH,
      language: "nginx",
      content: streamConf,
    },
    {
      id: "hnc-default.html",
      label: "默认站点页面",
      path: NGINX_DEFAULT_PAGE_PATH,
      language: "html",
      content: defaultPageHtml,
    },
    {
      id: "hnc-403.html",
      label: "403 禁止访问页",
      path: NGINX_FORBIDDEN_PAGE_PATH,
      language: "html",
      content: forbiddenPageHtml,
    },
  ]);
}

async function fetchIncrementalLogLines(
  hostId: string,
  logKind: "http" | "stream",
  filePath: string,
): Promise<string[]> {
  const prev = getLogOffset(hostId, logKind);
  const prevInode = prev?.inode ?? "";
  const prevOffset = prev?.byteOffset ?? 0;

  const script = [
    `FILE="${filePath}"`,
    'if [ ! -f "$FILE" ]; then echo "__NO_FILE__"; exit 0; fi',
    'INODE=$(stat -c "%i" "$FILE" 2>/dev/null || echo "")',
    'SIZE=$(stat -c "%s" "$FILE" 2>/dev/null || echo "0")',
    `START=${prevOffset}`,
    `if [ "$INODE" != "${prevInode}" ] || [ "$SIZE" -lt "$START" ]; then START=0; fi`,
    'echo "__META__=$INODE|$SIZE"',
    'if [ "$SIZE" -gt "$START" ]; then',
    '  echo "__DATA_BEGIN__"',
    '  tail -c +$((START + 1)) "$FILE" | head -c 2097152',
    '  echo ""',
    '  echo "__DATA_END__"',
    "fi",
  ].join("\n");

  const res = await sshExecutor.exec(hostId, script, {
    asRoot: true,
    meta: {
      category: "services",
      kind: "task",
      reason: `采集 Nginx 网关流量访问日志 (${logKind})`,
      metadata: { action: "流量采集", target: logKind },
    },
  });
  if (res.stdout.includes("__NO_FILE__")) {
    return [];
  }

  const metaMatch = /__META__=([^|\r\n]*)\|(\d+)/.exec(res.stdout);
  const nextInode = metaMatch?.[1]?.trim() ?? "";
  const fileSize = Number(metaMatch?.[2] ?? 0);

  const dataMatch = /__DATA_BEGIN__\r?\n([\s\S]*?)__DATA_END__/.exec(res.stdout);
  if (!dataMatch) {
    if (nextInode && fileSize > prevOffset) {
      saveLogOffset(hostId, logKind, nextInode, fileSize);
    }
    return [];
  }

  const rawChunk = dataMatch[1];
  const consumedBytes = Buffer.byteLength(rawChunk, "utf8");
  const baseStart = nextInode !== prevInode || fileSize < prevOffset ? 0 : prevOffset;
  const nextOffset = Math.min(fileSize, baseStart + consumedBytes);
  if (nextInode) {
    saveLogOffset(hostId, logKind, nextInode, nextOffset);
  }

  return rawChunk.split(/\r?\n/).filter(Boolean);
}

/**
 * 从全部勾选的 Nginx 节点增量拉取结构化 JSON 访问日志（HTTP + Stream），批量写入本地 SQLite。
 */
export async function collectTrafficLogsFromGateways(): Promise<ServiceLogCollectSummary> {
  const state = readServicesWorkspace();
  const collectedAt = new Date().toISOString();
  let insertedHttp = 0;
  let insertedStream = 0;
  const errors: string[] = [];

  await Promise.all(
    state.targetHostIds.map(async (hostId) => {
      const hostName = getSshHostRecord(hostId)?.name ?? hostId;
      try {
        const [httpLines, streamLines] = await Promise.all([
          fetchIncrementalLogLines(hostId, "http", NGINX_HTTP_LOG_PATH),
          fetchIncrementalLogLines(hostId, "stream", NGINX_STREAM_LOG_PATH),
        ]);

        const httpEntries = httpLines
          .map((line) => parseHttpJsonLogLine(line, hostId, hostName))
          .filter((x): x is HttpAccessLogEntry => x !== null);
        const streamEntries = streamLines
          .map((line) => parseStreamJsonLogLine(line, hostId, hostName))
          .filter((x): x is StreamAccessLogEntry => x !== null);

        insertedHttp += insertHttpAccessLogs(httpEntries);
        insertedStream += insertStreamAccessLogs(streamEntries);
      } catch (err) {
        errors.push(`${hostName}: ${err instanceof Error ? err.message : "日志拉取失败"}`);
      }
    }),
  );

  const summary: ServiceLogCollectSummary = {
    collectedAt,
    insertedHttp,
    insertedStream,
    errors,
  };
  saveLogCollectSummary(summary);
  return summary;
}

const MIN_NGINX_VERSION: [number, number, number] = [1, 18, 0];
const HTTP2_DIRECTIVE_VERSION: [number, number, number] = [1, 25, 1];

function compareVersionTuple(a: [number, number, number], b: [number, number, number]): number {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

function parseVersionTuple(versionStr?: string): [number, number, number] | null {
  if (!versionStr) return null;
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(versionStr);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/**
 * 解析目标主机 Nginx 能力探针脚本输出，评估是否满足反代/端口转发/SSL/日志采集需求。
 */
export function parseNginxCapabilityProbeOutput(
  stdout: string,
  hostId: string,
  hostName: string,
): NginxHostCapability {
  const checkedAt = new Date().toISOString();
  const readField = (key: string) => {
    const match = new RegExp(`^__${key}__=(.*)$`, "m").exec(stdout);
    return match?.[1]?.trim() ?? "";
  };

  const nginxInstalled = readField("NGINX_INSTALLED") === "1";
  const versionLine = readField("NGINX_VERSION_LINE");
  const versionMatch = /nginx\/([0-9]+\.[0-9]+\.[0-9]+)/i.exec(versionLine);
  const nginxVersion = versionMatch?.[1];
  const versionTuple = parseVersionTuple(nginxVersion);
  const versionOk = versionTuple
    ? compareVersionTuple(versionTuple, MIN_NGINX_VERSION) >= 0
    : false;

  const configureBlockMatch = /__NGINX_V_BEGIN__\r?\n([\s\S]*?)__NGINX_V_END__/.exec(stdout);
  const configureText = configureBlockMatch?.[1] ?? "";
  const hasSslModule = configureText.includes("--with-http_ssl_module");
  const hasHttp2Module = configureText.includes("--with-http_v2_module");
  const hasDynamicStream = readField("STREAM_MOD_FILE") === "1";
  const hasStaticStream = /(?:^|\s)--with-stream(?:\s|$)/.test(configureText);
  const hasStreamModule = hasStaticStream || hasDynamicStream;

  const nginxConfExists = readField("NGINX_CONF_EXISTS") === "1";
  const confDIncluded = readField("CONF_D_INCLUDED") === "1";
  const configTestOk = readField("NGINX_TEST_OK") === "1";
  const serviceActive = readField("NGINX_ACTIVE") === "active";

  const missing: string[] = [];
  const warnings: string[] = [];

  if (!nginxInstalled) {
    missing.push("未安装 Nginx（可前往「软件管理」一键安装）");
  } else {
    if (!nginxVersion || !versionOk) {
      missing.push(
        `Nginx 版本过低（当前 ${nginxVersion ?? "未知"}，要求 >= ${MIN_NGINX_VERSION.join(".")}）`,
      );
    } else if (versionTuple && compareVersionTuple(versionTuple, HTTP2_DIRECTIVE_VERSION) < 0) {
      warnings.push(
        `Nginx ${nginxVersion} 低于 1.25.1，若启用 HTTP/2 建议升级或关闭独立 http2 指令`,
      );
    }
    if (!hasSslModule) {
      missing.push("缺少 http_ssl_module（无法支持 HTTPS/SSL）");
    }
    if (!nginxConfExists) {
      missing.push("未找到 /etc/nginx/nginx.conf");
    }
    if (!hasStreamModule) {
      warnings.push("未检测到 stream 模块（如需 TCP/UDP 端口转发请安装 libnginx-mod-stream）");
    }
    if (!confDIncluded) {
      warnings.push("nginx.conf 未包含 /etc/nginx/conf.d/*.conf，请确认主配置结构");
    }
    if (!configTestOk) {
      warnings.push("当前 nginx -t 校验未通过，下发前请检查现有配置");
    }
    if (!serviceActive) {
      warnings.push("Nginx 服务当前未运行（下发时将尝试自动启动）");
    }
  }

  const ok = nginxInstalled && versionOk && hasSslModule && nginxConfExists;

  let message: string;
  if (!ok) {
    message = missing.join("；");
  } else {
    const mods = [
      hasSslModule ? "SSL" : null,
      hasHttp2Module ? "HTTP/2" : null,
      hasStreamModule ? "Stream" : null,
    ]
      .filter(Boolean)
      .join("/");
    const runLabel = serviceActive ? "运行中" : "未运行";
    const base = `nginx ${nginxVersion} · ${runLabel} · ${mods || "基础模块"}就绪`;
    message = warnings.length > 0 ? `${base}（提示：${warnings[0]}）` : base;
  }

  return {
    hostId,
    hostName,
    checkedAt,
    ok,
    nginxInstalled,
    nginxVersion,
    versionOk,
    hasSslModule,
    hasHttp2Module,
    hasStreamModule,
    nginxConfExists,
    confDIncluded,
    configTestOk,
    serviceActive,
    warnings,
    message,
  };
}

/**
 * 对指定（或当前全部目标）主机并发执行 Nginx 能力与版本校验，并持久化结果。
 */
export async function verifyNginxNodes(
  hostIds?: string[],
): Promise<{ state: ServicesWorkspaceState; capabilities: Record<string, NginxHostCapability> }> {
  const state = readServicesWorkspace();
  const targetIds = hostIds && hostIds.length > 0 ? hostIds : state.targetHostIds;

  const probeScript = [
    "if command -v nginx >/dev/null 2>&1; then",
    '  echo "__NGINX_INSTALLED__=1"',
    '  echo "__NGINX_VERSION_LINE__=$(nginx -v 2>&1 | head -n1)"',
    '  echo "__NGINX_V_BEGIN__"',
    "  nginx -V 2>&1 || true",
    '  echo "__NGINX_V_END__"',
    '  if [ -f /etc/nginx/nginx.conf ]; then echo "__NGINX_CONF_EXISTS__=1"; else echo "__NGINX_CONF_EXISTS__=0"; fi',
    '  if grep -Eq "include[[:space:]]+/etc/nginx/conf\\.d/" /etc/nginx/nginx.conf 2>/dev/null; then echo "__CONF_D_INCLUDED__=1"; else echo "__CONF_D_INCLUDED__=0"; fi',
    '  if ls /etc/nginx/modules-enabled/*stream*.conf >/dev/null 2>&1 || grep -Eq "^[[:space:]]*load_module[[:space:]]+.*ngx_stream_module\\.so" /etc/nginx/nginx.conf 2>/dev/null; then echo "__STREAM_MOD_FILE__=1"; else echo "__STREAM_MOD_FILE__=0"; fi',
    '  if nginx -t >/dev/null 2>&1; then echo "__NGINX_TEST_OK__=1"; else echo "__NGINX_TEST_OK__=0"; fi',
    '  ACTIVE=$(systemctl is-active nginx 2>/dev/null || echo "inactive")',
    '  echo "__NGINX_ACTIVE__=$ACTIVE"',
    "else",
    '  echo "__NGINX_INSTALLED__=0"',
    "fi",
  ].join("\n");

  const entries = await Promise.all(
    targetIds.map(async (hostId): Promise<[string, NginxHostCapability]> => {
      const hostName = getSshHostRecord(hostId)?.name ?? hostId;
      try {
        const res = await sshExecutor.exec(hostId, probeScript, {
          asRoot: true,
          meta: {
            category: "services",
            kind: "task",
            reason: "校验 Nginx 服务节点版本与模块能力",
            metadata: { action: "环境校验" },
          },
        });
        return [hostId, parseNginxCapabilityProbeOutput(res.stdout, hostId, hostName)];
      } catch (err) {
        const msg = err instanceof Error ? err.message : "SSH 连接或检测失败";
        return [
          hostId,
          {
            hostId,
            hostName,
            checkedAt: new Date().toISOString(),
            ok: false,
            nginxInstalled: false,
            versionOk: false,
            hasSslModule: false,
            hasHttp2Module: false,
            hasStreamModule: false,
            nginxConfExists: false,
            confDIncluded: false,
            configTestOk: false,
            serviceActive: false,
            warnings: [],
            message: `检测失败：${msg}`,
          },
        ];
      }
    }),
  );

  const capabilities = Object.fromEntries(entries);
  const nextState = saveNginxNodeCapabilities(capabilities);
  return { state: nextState, capabilities };
}
