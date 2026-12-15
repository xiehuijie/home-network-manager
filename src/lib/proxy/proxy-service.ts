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
    `if curl -fsS --max-time 2 "http://127.0.0.1:${ctrlPort}/version" >/dev/null 2>&1; then echo "__CTRL_OK__=1"; else echo "__CTRL_OK__=0"; fi`,
    `HOLDER=$(ss -tulnp 2>/dev/null | awk '$5 ~ /:53$/ {print $NF}' | head -n1 | sed -n 's/.*users:(("\\([^"]*\\)".*/\\1/p')`,
    'echo "__PORT53_HOLDER__=$HOLDER"',
  ].join("\n");

  const entries = await Promise.all(
    targetIds.map(async (hostId): Promise<[string, ProxyNodeCapability]> => {
      const hostName = getSshHostRecord(hostId)?.name ?? hostId;
      try {
        const res = await sshHostMonitor.runCommandOnHost(hostId, runAsRootScript(probeScript));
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

/**
 * 一键将透明代理配置（`/etc/mihomo/config.yaml`）下发至全部目标节点，开启 IP 转发、校验配置并重启服务。
 */
export async function deployTransparentProxyToNodes(
  hostIds?: string[],
): Promise<{ state: TransparentProxyWorkspaceState; results: ProxyNodeDeployResult[] }> {
  const state = readTransparentProxyWorkspace();
  const targetIds = hostIds && hostIds.length > 0 ? hostIds : state.targetHostIds;
  if (targetIds.length === 0) {
    throw new Error("请先勾选至少一台目标节点主机。");
  }

  const configYaml = buildMihomoConfigYaml(state);
  const configB64 = Buffer.from(configYaml, "utf8").toString("base64");
  const ctrlPort = Math.trunc(state.config.externalControllerPort || 9090);

  const deployScript = [
    "set -e",
    `if [ ! -x "${MIHOMO_BIN_PATH}" ] && ! command -v mihomo >/dev/null 2>&1; then`,
    '  echo "目标主机尚未安装 Mihomo，请先前往「软件管理」一键安装" >&2; exit 1',
    "fi",
    `mkdir -p "${MIHOMO_WORK_DIR}" "${MIHOMO_WORK_DIR}/providers"`,
    // 开启内核 IPv4 转发（网关透明代理必需）
    "cat > /etc/sysctl.d/99-hnc-transparent-proxy.conf <<EOF",
    "net.ipv4.ip_forward = 1",
    ...(state.config.ipv6 ? ["net.ipv6.conf.all.forwarding = 1"] : []),
    "EOF",
    "sysctl --system >/dev/null 2>&1 || sysctl -w net.ipv4.ip_forward=1 >/dev/null",
    `printf '%s' '${configB64}' | base64 -d > "${MIHOMO_CONFIG_PATH}"`,
    `BIN=$(command -v mihomo 2>/dev/null || echo "${MIHOMO_BIN_PATH}")`,
    `echo "[check] 校验 ${MIHOMO_CONFIG_PATH} ..."`,
    `"$BIN" -t -d "${MIHOMO_WORK_DIR}" -f "${MIHOMO_CONFIG_PATH}"`,
    `systemctl enable ${MIHOMO_SERVICE_NAME} >/dev/null 2>&1 || true`,
    `systemctl restart ${MIHOMO_SERVICE_NAME}`,
    "sleep 1",
    `ACTIVE=$(systemctl is-active ${MIHOMO_SERVICE_NAME} || true)`,
    'echo "[service] mihomo.service 状态: $ACTIVE"',
    'if [ "$ACTIVE" != "active" ]; then',
    `  journalctl -u ${MIHOMO_SERVICE_NAME} -n 20 --no-pager >&2 || true`,
    "  exit 1",
    "fi",
    `if curl -fsS --max-time 3 "http://127.0.0.1:${ctrlPort}/version" >/dev/null 2>&1; then`,
    `  echo "[controller] External Controller (127.0.0.1:${ctrlPort}) 响应正常"`,
    "fi",
  ].join("\n");

  const results: ProxyNodeDeployResult[] = await Promise.all(
    targetIds.map(async (hostId): Promise<ProxyNodeDeployResult> => {
      const hostName = getSshHostRecord(hostId)?.name ?? hostId;
      const deployedAt = new Date().toISOString();
      try {
        const res = await sshHostMonitor.runCommandOnHost(hostId, runAsRootScript(deployScript));
        const output = [res.stdout.trim(), res.stderr.trim()].filter(Boolean).join("\n");
        const ok = res.code === 0;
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
        return { hostId, hostName, ok: false, deployedAt, log: msg, error: msg };
      }
    }),
  );

  saveProxyDeployResults(results);
  const verified = await verifyProxyNodes(targetIds);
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
  const res = await sshHostMonitor.runCommandOnHost(hostId, runAsRootScript(script));
  if (res.code !== 0) {
    throw new Error(res.stderr.trim() || `执行 systemctl ${action} 失败`);
  }
  const verified = await verifyProxyNodes([hostId]);
  return verified.state;
}
