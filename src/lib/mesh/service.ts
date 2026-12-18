import {
  type ConfigDiffPlan,
  type PlannedFileWrite,
  inspectHostConfigDiff,
  summarizeConfigDiffPlan,
} from "../deploy/config-diff";
import type { ConfigFileSnapshot } from "../deploy/history-types";
import { runAsRootScript } from "../software/adapters/debian/helpers";
import { sshHostMonitor } from "../ssh/monitor";

import {
  buildHubRoamingWireGuardConfig,
  buildNodeWireGuardConfig,
  stripCidrMask,
  usesDedicatedRoamingInterface,
} from "./config-builder";
import {
  readMeshWorkspace,
  saveMeshCapabilities,
  saveMeshConnectivityReport,
  saveMeshDeployResults,
} from "./store";
import type {
  MeshClientConfig,
  MeshConnectivityReport,
  MeshNodeCapability,
  MeshNodeConfig,
  MeshNodeDeployResult,
  MeshNodeRuntimePeer,
  MeshNodeRuntimeStatus,
  MeshPingCheckItem,
  MeshRoamingClientStatus,
  MeshRoamingInterfaceRuntime,
  MeshRoamingNodeLatency,
  MeshWorkspaceState,
} from "./types";

/** 根据 IPv4 CIDR（如 `192.168.10.10/24`）计算网络段地址（如 `192.168.10.0/24`） */
export function computeIpv4NetworkCidr(ipWithPrefix: string): string | undefined {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(ipWithPrefix.trim());
  if (!match) return undefined;
  const octets = [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4])];
  const prefix = Number(match[5]);
  if (octets.some((o) => o > 255) || prefix < 8 || prefix > 32) return undefined;

  const ipNum =
    (((octets[0] << 24) >>> 0) | (octets[1] << 16) | (octets[2] << 8) | octets[3]) >>> 0;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  const net = (ipNum & mask) >>> 0;

  return `${(net >>> 24) & 255}.${(net >>> 16) & 255}.${(net >>> 8) & 255}.${net & 255}/${prefix}`;
}

async function probeSingleNodeCapability(
  hostId: string,
  interfaceName: string,
): Promise<MeshNodeCapability> {
  const checkedAt = new Date().toISOString();
  const safeIface = /^[a-z0-9_-]{1,15}$/i.test(interfaceName) ? interfaceName : "wg0";

  const script = [
    "LC_ALL=C",
    'export PATH="/usr/local/sbin:/usr/sbin:/sbin:$PATH"',
    'if [ "$(id -u)" = "0" ] || sudo -n true 2>/dev/null; then echo "ELEVATE=1"; else echo "ELEVATE=0"; fi',
    'if command -v wg >/dev/null 2>&1; then echo "WG=1"; echo "WG_VER=$(wg --version 2>/dev/null | head -n1)"; else echo "WG=0"; fi',
    'if command -v wg-quick >/dev/null 2>&1; then echo "WG_QUICK=1"; else echo "WG_QUICK=0"; fi',
    'if [ -d /sys/module/wireguard ] || modinfo wireguard >/dev/null 2>&1 || [ -n "$(find /lib/modules/"$(uname -r)" -name "wireguard.ko*" 2>/dev/null | head -n1)" ]; then echo "KMOD=1"; else echo "KMOD=0"; fi',
    'echo "IP_FWD=$(cat /proc/sys/net/ipv4/ip_forward 2>/dev/null || echo 0)"',
    `if ip link show dev "${safeIface}" >/dev/null 2>&1; then echo "WG_ACTIVE=1"; else echo "WG_ACTIVE=0"; fi`,
    "DEF_ROUTE=$(ip -4 route show default 2>/dev/null | head -n1)",
    'DEF_DEV=$(printf "%s" "$DEF_ROUTE" | awk \'{for(i=1;i<=NF;i++) if($i=="dev"){print $(i+1); exit}}\')',
    'DEF_GW=$(printf "%s" "$DEF_ROUTE" | awk \'{for(i=1;i<=NF;i++) if($i=="via"){print $(i+1); exit}}\')',
    'echo "DEF_DEV=$DEF_DEV"',
    'echo "DEF_GW=$DEF_GW"',
    'if [ -n "$DEF_DEV" ]; then',
    "  STATIC_ADDR=$(ip -o -4 addr show dev \"$DEF_DEV\" scope global 2>/dev/null | awk '{print $4}' | head -n1)",
    '  echo "STATIC_ADDR=$STATIC_ADDR"',
    "fi",
    'DNS_LIST=$(awk \'/^nameserver[[:space:]]+/ {print $2}\' /etc/resolv.conf 2>/dev/null | grep -E "^[0-9]+\\." | head -n2 | paste -sd "," -)',
    'echo "DNS_LIST=$DNS_LIST"',
  ].join("\n");

  try {
    const res = await sshHostMonitor.runCommandOnHost(hostId, script, {
      category: "mesh",
      kind: "task",
      reason: "校验 Mesh 节点 WireGuard 环境与能力",
      metadata: { action: "环境校验" },
    });
    let canElevate = false;
    let wgInstalled = false;
    let wgVersion: string | undefined;
    let wgQuickInstalled = false;
    let kernelModuleReady = false;
    let ipForwardEnabled = false;
    let currentWgActive = false;
    let detectedInterface: string | undefined;
    let detectedGateway: string | undefined;
    let detectedStaticAddress: string | undefined;
    let detectedDns: string[] = [];

    for (const line of res.stdout.split(/\r?\n/)) {
      if (line.startsWith("ELEVATE=")) canElevate = line.slice(8).trim() === "1";
      else if (line.startsWith("WG=")) wgInstalled = line.slice(3).trim() === "1";
      else if (line.startsWith("WG_VER=")) wgVersion = line.slice(7).trim() || undefined;
      else if (line.startsWith("WG_QUICK=")) wgQuickInstalled = line.slice(9).trim() === "1";
      else if (line.startsWith("KMOD=")) kernelModuleReady = line.slice(5).trim() === "1";
      else if (line.startsWith("IP_FWD=")) ipForwardEnabled = line.slice(7).trim() === "1";
      else if (line.startsWith("WG_ACTIVE=")) currentWgActive = line.slice(10).trim() === "1";
      else if (line.startsWith("DEF_DEV=")) detectedInterface = line.slice(8).trim() || undefined;
      else if (line.startsWith("DEF_GW=")) detectedGateway = line.slice(7).trim() || undefined;
      else if (line.startsWith("STATIC_ADDR="))
        detectedStaticAddress = line.slice(12).trim() || undefined;
      else if (line.startsWith("DNS_LIST=")) {
        detectedDns = line
          .slice(9)
          .trim()
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
      }
    }

    const detectedLanCidr = detectedStaticAddress
      ? computeIpv4NetworkCidr(detectedStaticAddress)
      : undefined;

    const missing: string[] = [];
    if (!canElevate) missing.push("无 root / 免密 sudo 权限");
    if (!wgInstalled || !wgQuickInstalled) missing.push("未安装 wireguard-tools");
    if (!kernelModuleReady) missing.push("内核未就绪 WireGuard 模块");

    const ok = missing.length === 0;
    const message = ok
      ? `校验通过${wgVersion ? ` (${wgVersion})` : ""}${!ipForwardEnabled ? " · 下发时将自动开启 IP 转发" : ""}`
      : `未就绪：${missing.join("，")}`;

    return {
      hostId,
      ok,
      checkedAt,
      sshReachable: true,
      canElevate,
      wgInstalled,
      wgVersion,
      wgQuickInstalled,
      kernelModuleReady,
      ipForwardEnabled,
      currentWgActive,
      detectedInterface,
      detectedStaticAddress,
      detectedGateway,
      detectedLanCidr,
      detectedDns,
      message,
    };
  } catch (err) {
    const error = err instanceof Error ? err.message : "SSH 连接失败";
    return {
      hostId,
      ok: false,
      checkedAt,
      sshReachable: false,
      canElevate: false,
      wgInstalled: false,
      wgQuickInstalled: false,
      kernelModuleReady: false,
      ipForwardEnabled: false,
      currentWgActive: false,
      message: `无法连接主机：${error}`,
      error,
    };
  }
}

/**
 * 步骤 2：并发校验所有（或指定）组网节点的 WireGuard 与网络环境能力，并缓存到后端。
 */
export async function verifyMeshNodes(hostIds?: string[]): Promise<MeshWorkspaceState> {
  const state = readMeshWorkspace();
  const targetIds =
    hostIds && hostIds.length > 0 ? hostIds : state.nodes.map((node) => node.hostId);

  if (targetIds.length === 0) {
    throw new Error("请先在第一步至少选定一台主机加入组网。");
  }

  const iface = state.global.interfaceName || "wg0";
  const entries = await Promise.all(
    targetIds.map(async (id) => [id, await probeSingleNodeCapability(id, iface)] as const),
  );

  const results: Record<string, MeshNodeCapability> = Object.fromEntries(entries);
  return saveMeshCapabilities(results);
}

async function deploySingleNode(
  state: MeshWorkspaceState,
  node: MeshNodeConfig,
): Promise<MeshNodeDeployResult> {
  const deployedAt = new Date().toISOString();
  const iface = state.global.interfaceName.trim() || "wg0";
  if (!/^[a-z0-9_-]{1,15}$/i.test(iface)) {
    return {
      hostId: node.hostId,
      nodeName: node.name,
      ok: false,
      deployedAt,
      log: "",
      error: `非法的 WireGuard 接口名：${iface}`,
    };
  }

  const confText = buildNodeWireGuardConfig(
    state.global,
    state.roaming,
    state.nodes,
    state.clients,
    node,
  );
  const confB64 = Buffer.from(confText, "utf8").toString("base64");

  const roamingConf = node.isHub
    ? buildHubRoamingWireGuardConfig(state.global, state.roaming, state.nodes, state.clients)
    : null;

  const roamLines: string[] = [];
  if (roamingConf) {
    const roamIface = roamingConf.interfaceName;
    if (!/^[a-z0-9_-]{1,15}$/i.test(roamIface)) {
      return {
        hostId: node.hostId,
        nodeName: node.name,
        ok: false,
        deployedAt,
        log: "",
        error: `非法的漫游接口名：${roamIface}`,
      };
    }
    const roamB64 = Buffer.from(roamingConf.config, "utf8").toString("base64");
    roamLines.push(
      `printf '%s' '${roamB64}' | base64 -d > /etc/wireguard/${roamIface}.conf`,
      `chmod 600 /etc/wireguard/${roamIface}.conf`,
      `systemctl enable wg-quick@${roamIface}.service 2>/dev/null || true`,
      `if systemctl is-active --quiet wg-quick@${roamIface}.service 2>/dev/null; then`,
      `  systemctl restart wg-quick@${roamIface}.service`,
      `elif ip link show dev ${roamIface} >/dev/null 2>&1; then`,
      `  wg-quick down ${roamIface} || true`,
      `  systemctl start wg-quick@${roamIface}.service || wg-quick up ${roamIface}`,
      "else",
      `  systemctl start wg-quick@${roamIface}.service || wg-quick up ${roamIface}`,
      "fi",
      `echo "=== wg show ${roamIface} ==="`,
      `wg show ${roamIface}`,
    );
  }

  const rootScript = [
    "set -eu",
    'export PATH="/usr/local/sbin:/usr/sbin:/sbin:$PATH"',
    "if ! command -v iptables >/dev/null 2>&1; then",
    '  echo "[mesh] 检测到缺少 iptables，正在自动安装..."',
    "  if command -v apt-get >/dev/null 2>&1; then",
    "    DEBIAN_FRONTEND=noninteractive apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq iptables",
    "  fi",
    "fi",
    "mkdir -p /etc/wireguard",
    "chmod 700 /etc/wireguard",
    `printf '%s' '${confB64}' | base64 -d > /etc/wireguard/${iface}.conf`,
    `chmod 600 /etc/wireguard/${iface}.conf`,
    "cat > /etc/sysctl.d/99-home-network-mesh.conf <<'EOF'",
    "net.ipv4.ip_forward = 1",
    "net.ipv4.conf.all.src_valid_mark = 1",
    "EOF",
    "sysctl -p /etc/sysctl.d/99-home-network-mesh.conf >/dev/null 2>&1 || sysctl -w net.ipv4.ip_forward=1 >/dev/null",
    `systemctl enable wg-quick@${iface}.service 2>/dev/null || true`,
    `if systemctl is-active --quiet wg-quick@${iface}.service 2>/dev/null; then`,
    `  systemctl restart wg-quick@${iface}.service`,
    `elif ip link show dev ${iface} >/dev/null 2>&1; then`,
    `  wg-quick down ${iface} || true`,
    `  systemctl start wg-quick@${iface}.service || wg-quick up ${iface}`,
    "else",
    `  systemctl start wg-quick@${iface}.service || wg-quick up ${iface}`,
    "fi",
    `echo "=== wg show ${iface} ==="`,
    `wg show ${iface}`,
    ...roamLines,
  ].join("\n");

  try {
    const res = await sshHostMonitor.runCommandOnHost(node.hostId, runAsRootScript(rootScript), {
      category: "mesh",
      kind: "task",
      reason: `下发 Mesh WireGuard 配置 (${node.name})`,
      metadata: { action: "配置下发" },
    });
    const combinedLog = [res.stdout, res.stderr].filter(Boolean).join("\n").trim();
    const ok = res.code === 0;
    return {
      hostId: node.hostId,
      nodeName: node.name,
      ok,
      deployedAt,
      log: combinedLog,
      error: ok ? undefined : `命令返回退出码 ${res.code ?? "unknown"}`,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "下发配置失败";
    return {
      hostId: node.hostId,
      nodeName: node.name,
      ok: false,
      deployedAt,
      log: "",
      error: message,
    };
  }
}

const MESH_SYSCTL_CONF_PATH = "/etc/sysctl.d/99-home-network-mesh.conf";
const MESH_SYSCTL_CONF_CONTENT = [
  "net.ipv4.ip_forward = 1",
  "net.ipv4.conf.all.src_valid_mark = 1",
  "",
].join("\n");

/**
 * 预览组网配置下发前，各节点目标文件与远端当前内容的差分。
 */
export async function previewMeshDeployDiff(hostIds?: string[]): Promise<ConfigDiffPlan> {
  const state = readMeshWorkspace();
  if (state.nodes.length === 0) {
    throw new Error("当前组网没有任何节点，请先完成节点配置。");
  }

  const targetNodes =
    hostIds && hostIds.length > 0
      ? state.nodes.filter((n) => hostIds.includes(n.hostId))
      : state.nodes;

  if (targetNodes.length === 0) {
    throw new Error("未找到匹配的组网目标节点。");
  }

  const iface = state.global.interfaceName.trim() || "wg0";
  if (!/^[a-z0-9_-]{1,15}$/i.test(iface)) {
    throw new Error(`非法的 WireGuard 接口名：${iface}`);
  }

  const hosts = await Promise.all(
    targetNodes.map(async (node) => {
      const confText = buildNodeWireGuardConfig(
        state.global,
        state.roaming,
        state.nodes,
        state.clients,
        node,
      );
      const planned: PlannedFileWrite[] = [
        {
          path: `/etc/wireguard/${iface}.conf`,
          content: confText,
          description: `WireGuard 组网主接口 (${iface}) 配置`,
        },
      ];

      if (node.isHub) {
        const roamingConf = buildHubRoamingWireGuardConfig(
          state.global,
          state.roaming,
          state.nodes,
          state.clients,
        );
        if (roamingConf && /^[a-z0-9_-]{1,15}$/i.test(roamingConf.interfaceName)) {
          planned.push({
            path: `/etc/wireguard/${roamingConf.interfaceName}.conf`,
            content: roamingConf.config,
            description: `Hub 移动漫游接口 (${roamingConf.interfaceName}) 配置`,
          });
        }
      }

      planned.push({
        path: MESH_SYSCTL_CONF_PATH,
        content: MESH_SYSCTL_CONF_CONTENT,
        description: "内核 IPv4 转发与源地址校验标记 sysctl 配置",
      });

      return inspectHostConfigDiff(node.hostId, node.name, planned, {
        category: "mesh",
        kind: "task",
        reason: `预览组网配置差分 (${node.name})`,
        metadata: { action: "差分比对" },
      });
    }),
  );

  return summarizeConfigDiffPlan(
    "mesh",
    `组网管理配置差分预览（${targetNodes.length} 台节点）`,
    hosts,
  );
}

/**
 * 步骤 4a：将生成的 WireGuard Mesh 配置与透明路由规则下发到所有（或指定）节点并生效。
 */
export async function deployMeshConfig(
  hostIds?: string[],
  onLog?: (chunk: string) => void,
): Promise<MeshWorkspaceState> {
  const state = readMeshWorkspace();
  if (state.nodes.length === 0) {
    throw new Error("当前组网没有任何节点，请先完成节点配置。");
  }

  const targetNodes =
    hostIds && hostIds.length > 0
      ? state.nodes.filter((n) => hostIds.includes(n.hostId))
      : state.nodes;

  onLog?.(
    `[mesh] 准备向 ${targetNodes.length} 台节点下发 WireGuard 组网配置（接口 ${state.global.interfaceName}）...\n`,
  );

  const results = await Promise.all(
    targetNodes.map(async (node) => {
      onLog?.(`\n=== [${node.name}] 开始推送 WireGuard 配置与透明路由规则 ===\n`);
      const res = await deploySingleNode(state, node);
      if (res.log) {
        onLog?.(`${res.log}\n`);
      }
      if (res.ok) {
        onLog?.(`\x1b[32m[OK] ${node.name} 下发并启动成功\x1b[0m\n`);
      } else {
        onLog?.(`\x1b[31m[FAIL] ${node.name} 下发失败: ${res.error ?? "未知错误"}\x1b[0m\n`);
      }
      return res;
    }),
  );

  const iface = state.global.interfaceName.trim() || "wg0";
  const snapshotFiles: ConfigFileSnapshot[] = [];
  for (const node of targetNodes) {
    snapshotFiles.push({
      id: `${node.hostId}-${iface}`,
      label: `${iface}.conf`,
      path: `/etc/wireguard/${iface}.conf`,
      language: "ini",
      hostName: node.name,
      content: buildNodeWireGuardConfig(
        state.global,
        state.roaming,
        state.nodes,
        state.clients,
        node,
      ),
    });
    if (node.isHub) {
      const roamingConf = buildHubRoamingWireGuardConfig(
        state.global,
        state.roaming,
        state.nodes,
        state.clients,
      );
      if (roamingConf) {
        snapshotFiles.push({
          id: `${node.hostId}-${roamingConf.interfaceName}`,
          label: `${roamingConf.interfaceName}.conf`,
          path: `/etc/wireguard/${roamingConf.interfaceName}.conf`,
          language: "ini",
          hostName: node.name,
          content: roamingConf.config,
        });
      }
    }
  }

  const okCount = results.filter((r) => r.ok).length;
  onLog?.(`\n[mesh] 下发汇总：成功 ${okCount}/${results.length} 台节点。\n`);
  return saveMeshDeployResults(results, snapshotFiles);
}

/** 解析 `wg show <iface> dump` 输出 */
export function parseWgDump(
  raw: string,
  labelByPubKey: Map<string, string>,
): { listenPort?: number; peers: MeshNodeRuntimePeer[] } {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return { peers: [] };

  // 第一行: private-key  public-key  listen-port  fwmark
  const ifaceParts = lines[0].split("\t");
  const listenPort =
    ifaceParts[2] && /^\d+$/.test(ifaceParts[2]) ? Number(ifaceParts[2]) : undefined;

  const nowSec = Math.floor(Date.now() / 1000);
  const peers: MeshNodeRuntimePeer[] = [];

  // 后续每行: public-key  preshared-key  endpoint  allowed-ips  latest-handshake  transfer-rx  transfer-tx  persistent-keepalive
  for (let i = 1; i < lines.length; i += 1) {
    const p = lines[i].split("\t");
    if (p.length < 7) continue;
    const pubKey = p[0];
    const endpoint = p[2] && p[2] !== "(none)" ? p[2] : undefined;
    const handshakeTs = /^\d+$/.test(p[4]) ? Number(p[4]) : 0;
    const latestHandshakeSec = handshakeTs > 0 ? Math.max(0, nowSec - handshakeTs) : undefined;
    const rxBytes = /^\d+$/.test(p[5]) ? Number(p[5]) : 0;
    const txBytes = /^\d+$/.test(p[6]) ? Number(p[6]) : 0;

    peers.push({
      publicKey: pubKey,
      label: labelByPubKey.get(pubKey),
      endpoint,
      latestHandshakeSec,
      rxBytes,
      txBytes,
    });
  }

  return { listenPort, peers };
}

export function parsePingLatency(output: string): { latencyMs?: number; packetLoss?: string } {
  const lossMatch = /(\d+(?:\.\d+)?%)\s+packet loss/i.exec(output);
  const rttMatch =
    /(?:rtt|round-trip)\s+min\/avg\/max(?:\/mdev)?\s*=\s*[\d.]+\/([\d.]+)\//i.exec(output) ??
    /time=([\d.]+)\s*ms/i.exec(output);

  return {
    latencyMs: rttMatch ? Number(rttMatch[1]) : undefined,
    packetLoss: lossMatch?.[1],
  };
}

const WG_PATH_PREFIX = 'export PATH="/usr/local/sbin:/usr/sbin:/sbin:$PATH"\n';

async function collectWgInterfaceDump(
  hostId: string,
  ifaceName: string,
  labelByPubKey: Map<string, string>,
  reason: string,
): Promise<MeshRoamingInterfaceRuntime> {
  try {
    const res = await sshHostMonitor.runCommandOnHost(
      hostId,
      runAsRootScript(`${WG_PATH_PREFIX}wg show ${ifaceName} dump`),
      {
        category: "mesh",
        kind: "task",
        reason,
        metadata: { action: "状态采集", target: ifaceName },
      },
    );
    if (res.code !== 0) {
      return {
        interfaceName: ifaceName,
        active: false,
        peers: [],
        error: res.stderr.trim() || `接口 ${ifaceName} 未启动`,
      };
    }
    const parsed = parseWgDump(res.stdout, labelByPubKey);
    return {
      interfaceName: ifaceName,
      active: true,
      listenPort: parsed.listenPort,
      peers: parsed.peers,
    };
  } catch (err) {
    return {
      interfaceName: ifaceName,
      active: false,
      peers: [],
      error: err instanceof Error ? err.message : "查询 WireGuard 状态失败",
    };
  }
}

export function summarizeRoamingClients(
  nodes: MeshNodeConfig[],
  enabledClients: MeshClientConfig[],
  hubRuntime: MeshNodeRuntimeStatus | undefined,
  dedicatedRoaming: boolean,
  pings: MeshPingCheckItem[],
): MeshRoamingClientStatus[] {
  const roamingPeers = dedicatedRoaming
    ? (hubRuntime?.roamingInterface?.peers ?? [])
    : (hubRuntime?.peers ?? []);
  const peerByPubKey = new Map(roamingPeers.map((p) => [p.publicKey, p]));
  const sortedNodes = [...nodes].sort((a, b) => Number(b.isHub) - Number(a.isHub));

  return enabledClients.map((client) => {
    const peer = peerByPubKey.get(client.publicKey);
    const handshakeOnline = Boolean(
      peer?.latestHandshakeSec !== undefined && peer.latestHandshakeSec < 300,
    );
    const toClientId = `client-${client.id}`;
    const nodeLatencies: MeshRoamingNodeLatency[] = sortedNodes.map((node) => {
      const ping = pings.find(
        (p) =>
          p.targetType === "roaming" && p.fromHostId === node.hostId && p.toHostId === toClientId,
      );
      return {
        fromHostId: node.hostId,
        fromName: node.name,
        isHub: node.isHub,
        ok: Boolean(ping?.ok),
        latencyMs: ping?.latencyMs,
        packetLoss: ping?.packetLoss,
        error: ping?.error,
      };
    });

    return {
      clientId: client.id,
      name: client.name,
      wgAddress: stripCidrMask(client.wgAddress),
      routeMode: client.routeMode,
      endpoint: peer?.endpoint,
      latestHandshakeSec: peer?.latestHandshakeSec,
      rxBytes: peer?.rxBytes ?? 0,
      txBytes: peer?.txBytes ?? 0,
      handshakeOnline,
      reachable: nodeLatencies.some((n) => n.ok),
      nodeLatencies,
    };
  });
}

/**
 * 步骤 4b：全网互联互通测试 —— 并发采集各节点（含 Hub 漫游接口）`wg show` 状态，
 * 并在节点间交叉测试隧道 IP、局域网互通，以及各节点到已启用漫游设备的连通性与延迟。
 */
export async function testMeshConnectivity(): Promise<MeshWorkspaceState> {
  const state = readMeshWorkspace();
  if (state.nodes.length === 0) {
    throw new Error("当前组网没有任何节点。");
  }

  const iface = state.global.interfaceName.trim() || "wg0";
  const dedicatedRoaming = usesDedicatedRoamingInterface(state.global, state.roaming);
  const roamIface = state.roaming.interfaceName.trim() || "wg-roam";
  const enabledClients = state.clients.filter((c) => c.enabled);

  const labelByPubKey = new Map<string, string>();
  for (const n of state.nodes) {
    labelByPubKey.set(n.publicKey, `节点 · ${n.name}`);
  }
  for (const c of state.clients) {
    labelByPubKey.set(c.publicKey, `客户端 · ${c.name}`);
  }

  // 1. 采集每个节点的 wg show dump（若 Hub 启用独立漫游接口，同时采集漫游接口）
  const nodeStatuses: MeshNodeRuntimeStatus[] = await Promise.all(
    state.nodes.map(async (node) => {
      const [mainDump, roamDump] = await Promise.all([
        collectWgInterfaceDump(
          node.hostId,
          iface,
          labelByPubKey,
          `采集 Mesh 隧道握手状态 (${iface})`,
        ),
        node.isHub && dedicatedRoaming
          ? collectWgInterfaceDump(
              node.hostId,
              roamIface,
              labelByPubKey,
              `采集 Hub 漫游接口握手状态 (${roamIface})`,
            )
          : Promise.resolve(undefined),
      ]);

      return {
        hostId: node.hostId,
        nodeName: node.name,
        interfaceName: mainDump.interfaceName,
        active: mainDump.active,
        listenPort: mainDump.listenPort,
        peers: mainDump.peers,
        roamingInterface: roamDump,
        error: mainDump.error,
      };
    }),
  );

  // 2. 交叉 Ping 测试（节点间隧道 IP + 跨站点 LAN 地址 + 各节点到已启用漫游设备 IP）
  const pingTasks: Array<Promise<MeshPingCheckItem>> = [];

  const enqueuePing = (params: {
    from: MeshNodeConfig;
    toHostId: string;
    toName: string;
    targetType: "tunnel" | "lan" | "roaming";
    targetIp: string;
  }) => {
    if (!/^[0-9.]+$/.test(params.targetIp)) return;
    pingTasks.push(
      (async (): Promise<MeshPingCheckItem> => {
        try {
          const res = await sshHostMonitor.runCommandOnHost(
            params.from.hostId,
            `LC_ALL=C ping -c 2 -W 2 ${params.targetIp}`,
            {
              category: "mesh",
              kind: "task",
              reason:
                params.targetType === "roaming"
                  ? `漫游设备连通性与延迟测试 (${params.from.name} → ${params.toName} ${params.targetIp})`
                  : `Mesh 互联互通测试 (${params.from.name} → ${params.targetIp})`,
              metadata: {
                action: params.targetType === "roaming" ? "漫游延迟测试" : "连通性测试",
                target: params.targetIp,
              },
            },
          );
          const { latencyMs, packetLoss } = parsePingLatency(`${res.stdout}\n${res.stderr}`);
          const ok = res.code === 0;
          return {
            fromHostId: params.from.hostId,
            fromName: params.from.name,
            toHostId: params.toHostId,
            toName: params.toName,
            targetType: params.targetType,
            targetIp: params.targetIp,
            ok,
            latencyMs,
            packetLoss,
            error: ok ? undefined : "目标不可达或超时",
          };
        } catch (err) {
          return {
            fromHostId: params.from.hostId,
            fromName: params.from.name,
            toHostId: params.toHostId,
            toName: params.toName,
            targetType: params.targetType,
            targetIp: params.targetIp,
            ok: false,
            error: err instanceof Error ? err.message : "Ping 执行失败",
          };
        }
      })(),
    );
  };

  for (const from of state.nodes) {
    // 2a. 站点两两之间：隧道 IP + LAN IP
    for (const to of state.nodes) {
      if (from.hostId === to.hostId) continue;

      enqueuePing({
        from,
        toHostId: to.hostId,
        toName: to.name,
        targetType: "tunnel",
        targetIp: stripCidrMask(to.wgAddress),
      });

      const lanTarget = stripCidrMask(to.staticAddress) || to.routerGateway.trim();
      if (lanTarget) {
        enqueuePing({
          from,
          toHostId: to.hostId,
          toName: to.name,
          targetType: "lan",
          targetIp: lanTarget,
        });
      }
    }

    // 2b. 各节点 → 已启用漫游设备隧道 IP
    for (const client of enabledClients) {
      enqueuePing({
        from,
        toHostId: `client-${client.id}`,
        toName: client.name,
        targetType: "roaming",
        targetIp: stripCidrMask(client.wgAddress),
      });
    }
  }

  const pings = await Promise.all(pingTasks);

  const hubNode = state.nodes.find((n) => n.isHub) ?? state.nodes[0];
  const hubRuntime = hubNode ? nodeStatuses.find((n) => n.hostId === hubNode.hostId) : undefined;
  const roamingClients = summarizeRoamingClients(
    state.nodes,
    enabledClients,
    hubRuntime,
    dedicatedRoaming,
    pings,
  );

  const sitePings = pings.filter((p) => p.targetType !== "roaming");
  const allNodesActive = nodeStatuses.every(
    (n) => n.active && (!n.roamingInterface || n.roamingInterface.active),
  );
  // 若漫游设备当前可达（至少被某台节点 Ping 通），则期望全部节点都能转发连通它；离线漫游设备不误报站点故障
  const reachableRoamingAllNodesOk = roamingClients
    .filter((c) => c.reachable)
    .every((c) => c.nodeLatencies.every((l) => l.ok));

  const overallOk = allNodesActive && sitePings.every((p) => p.ok) && reachableRoamingAllNodesOk;

  const report: MeshConnectivityReport = {
    testedAt: new Date().toISOString(),
    overallOk,
    pings,
    nodes: nodeStatuses,
    roamingClients,
  };

  return saveMeshConnectivityReport(report);
}
