import {
  type ConfigDiffPlan,
  type PlannedFileWrite,
  inspectHostConfigDiff,
  summarizeConfigDiffPlan,
} from "../deploy/config-diff";
import { getGitHubAccessSettings, resolveGitHubUrl } from "../github/access";

import { runAsRootScript } from "../software/adapters/debian/helpers";
import { sshHostMonitor } from "../ssh/monitor";
import { getSshHostRecord } from "../ssh/store";

import {
  MIHOMO_BIN_PATH,
  MIHOMO_CONFIG_PATH,
  MIHOMO_SERVICE_NAME,
  MIHOMO_UI_DIR,
  MIHOMO_WORK_DIR,
  buildMihomoConfigYaml,
} from "./config-builder";
import {
  readTransparentProxyWorkspace,
  saveProxyDeployResults,
  saveProxyNodeCapabilities,
} from "./store";
import type {
  ProxyNodeCapability,
  ProxyNodeDeployResult,
  TransparentProxyWorkspaceState,
} from "./types";

/**
 * 解析目标节点透明代理环境探针输出。
 */
export function parseProxyCapabilityProbeOutput(
  stdout: string,
  hostId: string,
  hostName: string,
): ProxyNodeCapability {
  const checkedAt = new Date().toISOString();
  const readField = (key: string) => {
    const match = new RegExp(`^__${key}__=(.*)$`, "m").exec(stdout);
    return match?.[1]?.trim() ?? "";
  };

  const mihomoInstalled = readField("MIHOMO_INSTALLED") === "1";
  const versionLine = readField("MIHOMO_VERSION");
  const versionMatch = /v?([0-9]+\.[0-9]+\.[0-9]+(?:-[a-z0-9.]+)?)/i.exec(versionLine);
  const mihomoVersion = versionMatch?.[1] ? `v${versionMatch[1]}` : undefined;

  const tunAvailable = readField("TUN_AVAILABLE") === "1";
  const ipForwardEnabled = readField("IP_FORWARD") === "1";
  const serviceActive = readField("MIHOMO_ACTIVE") === "active";
  const uiInstalled = readField("UI_INSTALLED") === "1";
  const controllerReachable = readField("CTRL_OK") === "1";
  const dnsPort53Holder = readField("PORT53_HOLDER") || undefined;

  const missing: string[] = [];
  const warnings: string[] = [];

  if (!mihomoInstalled) {
    missing.push("未安装 Mihomo 核心（请前往「软件管理」一键安装）");
  }
  if (!tunAvailable) {
    missing.push("缺少 /dev/net/tun 设备（请确认内核已加载 tun 模块）");
  }
  if (!uiInstalled) {
    warnings.push("尚未部署本地可视化面板（可在「软件管理」中安装/更新 Mihomo）");
  }
  if (!ipForwardEnabled) {
    warnings.push("net.ipv4.ip_forward 未开启（下发配置时将自动启用）");
  }
  if (dnsPort53Holder && !dnsPort53Holder.toLowerCase().includes("mihomo")) {
    warnings.push(`53 端口当前被 ${dnsPort53Holder} 占用（下发时请确认 DNS 监听端口）`);
  }
  if (mihomoInstalled && !serviceActive) {
    warnings.push("Mihomo 服务当前未运行");
  }

  const ok = mihomoInstalled && tunAvailable;
  let message: string;
  if (!ok) {
    message = missing.join("；");
  } else {
    const parts = [
      `mihomo ${mihomoVersion ?? "已安装"}`,
      serviceActive ? "运行中" : "未运行",
      uiInstalled ? "面板就绪" : "无本地面板",
    ];
    const base = parts.join(" · ");
    message = warnings.length > 0 ? `${base}（${warnings[0]}）` : base;
  }

  return {
    hostId,
    hostName,
    checkedAt,
    ok,
    mihomoInstalled,
    mihomoVersion,
    tunAvailable,
    ipForwardEnabled,
    serviceActive,
    uiInstalled,
    controllerReachable,
    dnsPort53Holder,
    warnings,
    message,
  };
}

/**
 * 并发检测目标节点的 Mihomo、TUN、IP 转发、可视化面板与控制器状态。
 */
export async function verifyProxyNodes(hostIds?: string[]): Promise<{
  state: TransparentProxyWorkspaceState;
  capabilities: Record<string, ProxyNodeCapability>;
}> {
  const state = readTransparentProxyWorkspace();
  const targetIds = hostIds && hostIds.length > 0 ? hostIds : state.targetHostIds;
  const ctrlPort = Math.trunc(state.config.externalControllerPort || 9090);
  const safeSecret = state.config.secret.trim().replace(/'/g, "'\\''");
  const authHeaderArg = safeSecret ? `-H 'Authorization: Bearer ${safeSecret}' ` : "";

  const probeScript = [
    `if [ -x "${MIHOMO_BIN_PATH}" ] || command -v mihomo >/dev/null 2>&1; then`,
    '  BIN=$(command -v mihomo 2>/dev/null || echo "/usr/local/bin/mihomo")',
    '  echo "__MIHOMO_INSTALLED__=1"',
    '  echo "__MIHOMO_VERSION__=$("$BIN" -v 2>&1 | head -n1)"',
    "else",
    '  echo "__MIHOMO_INSTALLED__=0"',
    "fi",
    'if [ -c /dev/net/tun ]; then echo "__TUN_AVAILABLE__=1"; else echo "__TUN_AVAILABLE__=0"; fi',
    "IPF=$(cat /proc/sys/net/ipv4/ip_forward 2>/dev/null || echo 0)",
    'echo "__IP_FORWARD__=$IPF"',
    `ACTIVE=$(systemctl is-active ${MIHOMO_SERVICE_NAME} 2>/dev/null || echo "inactive")`,
    'echo "__MIHOMO_ACTIVE__=$ACTIVE"',
    `if [ -f "${MIHOMO_UI_DIR}/index.html" ]; then echo "__UI_INSTALLED__=1"; else echo "__UI_INSTALLED__=0"; fi`,
    `if curl -fsS --max-time 2 ${authHeaderArg}"http://127.0.0.1:${ctrlPort}/version" >/dev/null 2>&1; then echo "__CTRL_OK__=1"; else echo "__CTRL_OK__=0"; fi`,
    `HOLDER=$(ss -tulnp 2>/dev/null | awk '$5 ~ /:53$/ {print $NF}' | head -n1 | sed -n 's/.*users:(("\\([^"]*\\)".*/\\1/p')`,
    'echo "__PORT53_HOLDER__=$HOLDER"',
  ].join("\n");

  const entries = await Promise.all(
    targetIds.map(async (hostId): Promise<[string, ProxyNodeCapability]> => {
      const hostName = getSshHostRecord(hostId)?.name ?? hostId;
      try {
        const res = await sshHostMonitor.runCommandOnHost(hostId, runAsRootScript(probeScript), {
          category: "proxy",
          kind: "task",
          reason: "探测透明代理节点 Mihomo 状态与环境",
          metadata: { action: "状态探测" },
        });
        return [hostId, parseProxyCapabilityProbeOutput(res.stdout, hostId, hostName)];
      } catch (err) {
        const msg = err instanceof Error ? err.message : "SSH 连接或检测失败";
        return [
          hostId,
          {
            hostId,
            hostName,
            checkedAt: new Date().toISOString(),
            ok: false,
            mihomoInstalled: false,
            tunAvailable: false,
            ipForwardEnabled: false,
            serviceActive: false,
            uiInstalled: false,
            controllerReachable: false,
            warnings: [],
            message: `检测失败：${msg}`,
          },
        ];
      }
    }),
  );

  const capabilities = Object.fromEntries(entries);
  const nextState = saveProxyNodeCapabilities(capabilities);
  return { state: nextState, capabilities };
}

function buildProxySysctlContent(ipv6: boolean): string {
  return [
    "net.ipv4.ip_forward = 1",
    ...(ipv6
      ? [
          "net.ipv6.conf.all.forwarding = 1",
          "net.ipv6.conf.all.accept_ra = 2",
          "net.ipv6.conf.default.accept_ra = 2",
        ]
      : []),
    "",
  ].join("\n");
}

function buildMihomoServiceUnitContent(): string {
  return [
    "[Unit]",
    "Description=Mihomo (Clash Meta) Transparent Proxy Service",
    "After=network-online.target nss-lookup.target",
    "Wants=network-online.target",
    "",
    "[Service]",
    "Type=simple",
    "LimitNPROC=500",
    "LimitNOFILE=1000000",
    "CapabilityBoundingSet=CAP_NET_ADMIN CAP_NET_RAW CAP_NET_BIND_SERVICE CAP_SYS_TIME CAP_SYS_PTRACE CAP_DAC_READ_SEARCH CAP_DAC_OVERRIDE",
    "AmbientCapabilities=CAP_NET_ADMIN CAP_NET_RAW CAP_NET_BIND_SERVICE CAP_SYS_TIME CAP_SYS_PTRACE CAP_DAC_READ_SEARCH CAP_DAC_OVERRIDE",
    `ExecStart=${MIHOMO_BIN_PATH} -d ${MIHOMO_WORK_DIR}`,
    "ExecReload=/bin/kill -HUP $MAINPID",
    "Restart=on-failure",
    "RestartSec=3s",
    "",
    "[Install]",
    "WantedBy=multi-user.target",
    "",
  ].join("\n");
}

/**
 * 预览透明代理下发前，各目标节点文件与远端当前内容的差分。
 */
export async function previewProxyDeployDiff(hostIds?: string[]): Promise<ConfigDiffPlan> {
  const state = readTransparentProxyWorkspace();
  const targetIds = hostIds && hostIds.length > 0 ? hostIds : state.targetHostIds;
  if (targetIds.length === 0) {
    throw new Error("请先勾选至少一台目标节点主机。");
  }

  const configYaml = buildMihomoConfigYaml(state);
  const sysctlContent = buildProxySysctlContent(state.config.ipv6);
  const serviceUnitContent = buildMihomoServiceUnitContent();

  const planned: PlannedFileWrite[] = [
    {
      path: MIHOMO_CONFIG_PATH,
      content: configYaml,
      description: "Mihomo 透明代理核心配置 (YAML)",
    },
    {
      path: "/etc/sysctl.d/99-hnc-transparent-proxy.conf",
      content: sysctlContent,
      description: "透明代理内核 IP 转发与 IPv6 RA sysctl 配置",
    },
    {
      path: `/etc/systemd/system/${MIHOMO_SERVICE_NAME}`,
      content: serviceUnitContent,
      description: "Mihomo systemd 服务单元（仅缺失时自动补齐）",
      onlyIfMissing: true,
    },
  ];

  const hosts = await Promise.all(
    targetIds.map((hostId) => {
      const hostName = getSshHostRecord(hostId)?.name ?? hostId;
      return inspectHostConfigDiff(hostId, hostName, planned, {
        category: "proxy",
        kind: "task",
        reason: `预览透明代理配置差分 (${hostName})`,
        metadata: { action: "差分比对" },
      });
    }),
  );

  return summarizeConfigDiffPlan(
    "proxy",
    `透明代理配置差分预览（${targetIds.length} 台节点）`,
    hosts,
  );
}

/**
 * 一键将透明代理配置（`/etc/mihomo/config.yaml`）下发至全部目标节点，开启 IP 转发、校验配置并重启服务。
 */
export async function deployTransparentProxyToNodes(
  hostIds?: string[],
  onLog?: (chunk: string) => void,
): Promise<{ state: TransparentProxyWorkspaceState; results: ProxyNodeDeployResult[] }> {
  const state = readTransparentProxyWorkspace();
  const targetIds = hostIds && hostIds.length > 0 ? hostIds : state.targetHostIds;
  if (targetIds.length === 0) {
    throw new Error("请先勾选至少一台目标节点主机。");
  }

  onLog?.(
    `[proxy] 已生成 Mihomo 配置（模式: ${state.config.mode}，控制面板: ${state.config.externalControllerBind}:${state.config.externalControllerPort}），准备推送至 ${targetIds.length} 台节点...\n`,
  );

  const configYaml = buildMihomoConfigYaml(state);
  const configB64 = Buffer.from(configYaml, "utf8").toString("base64");
  const ctrlPort = Math.trunc(state.config.externalControllerPort || 9090);
  const safeSecret = state.config.secret.trim().replace(/'/g, "'\\''");
  const authHeaderArg = safeSecret ? `-H 'Authorization: Bearer ${safeSecret}' ` : "";

  const githubSettings = getGitHubAccessSettings();
  const githubGeoDataUrl = resolveGitHubUrl(
    "https://github.com/MetaCubeX/meta-rules-dat/releases/download/latest/__NAME__",
    githubSettings,
  ).replace("__NAME__", "$NAME");
  const geoDataCandidateUrls =
    githubSettings.mode === "mirror"
      ? [
          githubGeoDataUrl,
          "https://fastly.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/$NAME",
          "https://testingcf.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/$NAME",
          "https://gcore.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/$NAME",
        ]
      : [
          "https://fastly.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/$NAME",
          "https://testingcf.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/$NAME",
          "https://gcore.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/$NAME",
          githubGeoDataUrl,
        ];

  const zashboardUrl = resolveGitHubUrl(
    "https://github.com/Zephyruso/zashboard/releases/latest/download/dist.zip",
    githubSettings,
  );

  const deployScript = [
    "set -e",
    `if [ ! -x "${MIHOMO_BIN_PATH}" ] && ! command -v mihomo >/dev/null 2>&1; then`,
    '  echo "目标主机尚未安装 Mihomo，请先前往「软件管理」一键安装" >&2; exit 1',
    "fi",
    `mkdir -p "${MIHOMO_WORK_DIR}" "${MIHOMO_WORK_DIR}/providers" "${MIHOMO_UI_DIR}"`,
    // 预拉取 GeoIP / GeoSite 数据文件（结合系统设置中的 GitHub 访问方式与镜像源）
    "download_geodata() {",
    '  FILE="$1"; NAME="$2"',
    '  if [ -s "$FILE" ]; then return 0; fi',
    '  echo "[geodata] 缺少 $NAME，正在预下载..."',
    "  for URL in \\",
    ...geoDataCandidateUrls.map((u, idx) =>
      idx === geoDataCandidateUrls.length - 1 ? `    "${u}"; do` : `    "${u}" \\`,
    ),
    '    if curl -fsSL --connect-timeout 8 --max-time 35 "$URL" -o "$FILE.tmp" && [ -s "$FILE.tmp" ]; then',
    '      mv -f "$FILE.tmp" "$FILE"',
    '      echo "[geodata] 已就绪: $FILE"',
    "      return 0",
    "    fi",
    '    rm -f "$FILE.tmp"',
    "  done",
    '  echo "[geodata] 警告: 未能下载 $NAME，将交由 Mihomo 自行尝试" >&2',
    "}",
    `download_geodata "${MIHOMO_WORK_DIR}/geoip.metadb" "geoip.metadb"`,
    `download_geodata "${MIHOMO_WORK_DIR}/geoip.dat" "geoip.dat"`,
    `download_geodata "${MIHOMO_WORK_DIR}/geosite.dat" "geosite.dat"`,
    // 若可视化面板文件缺失（例如此前安装中断），自动补齐 Zashboard 面板（不阻塞服务启动）
    `if [ ! -f "${MIHOMO_UI_DIR}/index.html" ]; then`,
    `  echo "[ui] 未检测到可视化面板，正在从 ${zashboardUrl} 自动补齐..."`,
    "  UI_TMP=$(mktemp -d)",
    "  if ! command -v unzip >/dev/null 2>&1; then apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq unzip >/dev/null 2>&1 || true; fi",
    `  if command -v unzip >/dev/null 2>&1 && curl -fsSL --connect-timeout 10 --max-time 45 "${zashboardUrl}" -o "$UI_TMP/ui.zip"; then`,
    '    unzip -qo "$UI_TMP/ui.zip" -d "$UI_TMP/ui-dist"',
    `    rm -rf "${MIHOMO_UI_DIR}" && mkdir -p "${MIHOMO_UI_DIR}"`,
    `    if [ -d "$UI_TMP/ui-dist/dist" ]; then cp -a "$UI_TMP/ui-dist/dist/." "${MIHOMO_UI_DIR}/"; else cp -a "$UI_TMP/ui-dist/." "${MIHOMO_UI_DIR}/"; fi`,
    '    echo "[ui] Zashboard 可视化面板已就绪"',
    "  else",
    '    echo "[ui] 警告: 可视化面板下载失败，不影响 Mihomo 代理核心启动" >&2',
    "  fi",
    '  rm -rf "$UI_TMP"',
    "fi",
    // 开启内核 IPv4 转发（网关透明代理必需）；开启 IPv6 转发时同步保留 accept_ra=2 避免 SLAAC 默认路由丢失
    "cat > /etc/sysctl.d/99-hnc-transparent-proxy.conf <<EOF",
    "net.ipv4.ip_forward = 1",
    ...(state.config.ipv6
      ? [
          "net.ipv6.conf.all.forwarding = 1",
          "net.ipv6.conf.all.accept_ra = 2",
          "net.ipv6.conf.default.accept_ra = 2",
        ]
      : []),
    "EOF",
    "sysctl --system >/dev/null 2>&1 || sysctl -w net.ipv4.ip_forward=1 >/dev/null",
    `printf '%s' '${configB64}' | base64 -d > "${MIHOMO_CONFIG_PATH}"`,
    `BIN=$(command -v mihomo 2>/dev/null || echo "${MIHOMO_BIN_PATH}")`,
    `echo "[check] 校验 ${MIHOMO_CONFIG_PATH} ..."`,
    `"$BIN" -t -d "${MIHOMO_WORK_DIR}" -f "${MIHOMO_CONFIG_PATH}"`,
    // 若 systemd 单元缺失（例如手动安装或此前安装中断），自动补齐 mihomo.service
    `if [ ! -f "/etc/systemd/system/${MIHOMO_SERVICE_NAME}" ] && ! systemctl list-unit-files "${MIHOMO_SERVICE_NAME}" --no-legend 2>/dev/null | grep -q "${MIHOMO_SERVICE_NAME}"; then`,
    `  echo "[systemd] 未检测到 ${MIHOMO_SERVICE_NAME}，自动创建服务单元..."`,
    `  cat > "/etc/systemd/system/${MIHOMO_SERVICE_NAME}" <<EOF`,
    "[Unit]",
    "Description=Mihomo (Clash Meta) Transparent Proxy Service",
    "After=network-online.target nss-lookup.target",
    "Wants=network-online.target",
    "",
    "[Service]",
    "Type=simple",
    "LimitNPROC=500",
    "LimitNOFILE=1000000",
    "CapabilityBoundingSet=CAP_NET_ADMIN CAP_NET_RAW CAP_NET_BIND_SERVICE CAP_SYS_TIME CAP_SYS_PTRACE CAP_DAC_READ_SEARCH CAP_DAC_OVERRIDE",
    "AmbientCapabilities=CAP_NET_ADMIN CAP_NET_RAW CAP_NET_BIND_SERVICE CAP_SYS_TIME CAP_SYS_PTRACE CAP_DAC_READ_SEARCH CAP_DAC_OVERRIDE",
    `ExecStart=\${BIN} -d ${MIHOMO_WORK_DIR}`,
    "ExecReload=/bin/kill -HUP $MAINPID",
    "Restart=on-failure",
    "RestartSec=3s",
    "",
    "[Install]",
    "WantedBy=multi-user.target",
    "EOF",
    "  systemctl daemon-reload",
    "fi",
    `systemctl enable ${MIHOMO_SERVICE_NAME} >/dev/null 2>&1 || true`,
    `systemctl restart ${MIHOMO_SERVICE_NAME}`,
    // Mihomo 加载 GeoSite/GeoIP 规则通常需要 2~4 秒，轮询等待控制器端口就绪
    "CTRL_READY=0",
    "for i in 1 2 3 4 5 6 7 8; do",
    `  if curl -fsS --max-time 2 ${authHeaderArg}"http://127.0.0.1:${ctrlPort}/version" >/dev/null 2>&1; then`,
    "    CTRL_READY=1",
    "    break",
    "  fi",
    "  sleep 1",
    "done",
    `ACTIVE=$(systemctl is-active ${MIHOMO_SERVICE_NAME} || true)`,
    'echo "[service] mihomo.service 状态: $ACTIVE"',
    'if [ "$ACTIVE" != "active" ]; then',
    `  journalctl -u ${MIHOMO_SERVICE_NAME} -n 20 --no-pager >&2 || true`,
    "  exit 1",
    "fi",
    'if [ "$CTRL_READY" = "1" ]; then',
    `  echo "[controller] External Controller (127.0.0.1:${ctrlPort}) 响应正常"`,
    "fi",
  ].join("\n");

  const results: ProxyNodeDeployResult[] = await Promise.all(
    targetIds.map(async (hostId): Promise<ProxyNodeDeployResult> => {
      const hostName = getSshHostRecord(hostId)?.name ?? hostId;
      const deployedAt = new Date().toISOString();
      onLog?.(`\n=== [${hostName}] 开始推送 Mihomo 透明代理配置并重启服务 ===\n`);
      try {
        let collected = "";
        const deployMeta = {
          category: "proxy" as const,
          kind: "task" as const,
          reason: `下发透明代理 Mihomo 配置 (${hostName})`,
          metadata: { action: "配置下发" },
        };
        const res = onLog
          ? await sshHostMonitor.runCommandStreamOnHost(
              hostId,
              runAsRootScript(deployScript),
              (chunk) => {
                collected += chunk;
                onLog(chunk);
              },
              undefined,
              deployMeta,
            )
          : await sshHostMonitor.runCommandOnHost(
              hostId,
              runAsRootScript(deployScript),
              deployMeta,
            );
        const output = onLog
          ? collected.trim()
          : [
              ((res as { stdout?: string }).stdout ?? "").trim(),
              ((res as { stderr?: string }).stderr ?? "").trim(),
            ]
              .filter(Boolean)
              .join("\n");
        const ok = res.code === 0;
        if (ok) {
          onLog?.(`\x1b[32m[OK] ${hostName} Mihomo 配置下发并启动成功\x1b[0m\n`);
        } else {
          onLog?.(`\x1b[31m[FAIL] ${hostName} 退出码 ${res.code ?? "unknown"}\x1b[0m\n`);
        }
        return {
          hostId,
          hostName,
          ok,
          deployedAt,
          log: output || (ok ? "下发并启动成功。" : "下发失败。"),
          error: ok ? undefined : `退出码 ${res.code ?? "unknown"}`,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : "下发失败";
        onLog?.(`\x1b[31m[FAIL] ${hostName}: ${msg}\x1b[0m\n`);
        return { hostId, hostName, ok: false, deployedAt, log: msg, error: msg };
      }
    }),
  );

  saveProxyDeployResults(results, [
    {
      id: "mihomo-config.yaml",
      label: "Mihomo 主配置",
      path: `${MIHOMO_WORK_DIR}/config.yaml`,
      language: "yaml",
      content: configYaml,
    },
  ]);
  onLog?.("\n[proxy] 正在复检目标节点 Mihomo 运行状态与面板连通性...\n");
  const verified = await verifyProxyNodes(targetIds);
  const okCount = results.filter((r) => r.ok).length;
  onLog?.(`[proxy] 下发汇总：成功 ${okCount}/${results.length} 台节点。\n`);
  return { state: verified.state, results };
}

/**
 * 控制单台节点上的 mihomo.service 启停/重启并刷新该节点状态。
 */
export async function controlMihomoServiceOnNode(
  hostId: string,
  action: "start" | "stop" | "restart",
): Promise<TransparentProxyWorkspaceState> {
  const script = `systemctl ${action} ${MIHOMO_SERVICE_NAME}`;
  const res = await sshHostMonitor.runCommandOnHost(hostId, runAsRootScript(script), {
    category: "proxy",
    kind: "task",
    reason: `透明代理服务控制 (systemctl ${action} ${MIHOMO_SERVICE_NAME})`,
    metadata: { action: `服务${action}` },
  });
  if (res.code !== 0) {
    throw new Error(res.stderr.trim() || `执行 systemctl ${action} 失败`);
  }
  const verified = await verifyProxyNodes([hostId]);
  return verified.state;
}
