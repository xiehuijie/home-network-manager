import { getDeployJobState } from "../deploy/deploy-job-manager";
import {
  getClientLinkMode,
  partitionEnabledClients,
  usesDedicatedRoamingInterface,
} from "./client-link";
import { formatWireGuardEndpoint } from "./endpoint";
import type {
  MeshClientConfig,
  MeshClientLinkMode,
  MeshGlobalConfig,
  MeshNodeConfig,
  MeshRoamingConfig,
  MeshRouterRouteHint,
} from "./types";

export { usesDedicatedRoamingInterface };

/** 从 `10.10.0.0/24` 提取前缀长度（默认 24） */
export function extractCidrPrefix(cidr: string, fallback = 24): number {
  const match = /\/(\d{1,2})$/.exec(cidr.trim());
  if (!match) return fallback;
  const n = Number(match[1]);
  return Number.isInteger(n) && n >= 8 && n <= 32 ? n : fallback;
}

/** 从 `192.168.10.10/24` 中提取纯 IP 部分 `192.168.10.10` */
export function stripCidrMask(ipOrCidr: string): string {
  return ipOrCidr.trim().split("/")[0] ?? ipOrCidr.trim();
}

/** 规范化逗号分隔的 CIDR 列表并去重 */
function dedupeCidrs(list: Array<string | undefined>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    if (!item) continue;
    for (const part of item.split(",")) {
      const trimmed = part.trim();
      if (trimmed && !seen.has(trimmed)) {
        seen.add(trimmed);
        out.push(trimmed);
      }
    }
  }
  return out;
}

/**
 * 直连模式下客户端连接指定节点时使用的 Endpoint：
 * - 普通节点：节点自身公网 Endpoint + 节点 wg0 监听端口
 * - Hub 节点自身未填 Endpoint 时回退漫游入口地址的 host，但端口仍用 Hub 的 wg0 监听端口（不能打到 wg-roam 端口）
 */
export function formatNodeClientEndpoint(
  node: MeshNodeConfig,
  global: MeshGlobalConfig,
  roaming: MeshRoamingConfig,
): string | null {
  const port = node.listenPort || global.listenPort;
  const directInput = node.parsedEndpoint ?? node.endpoint.trim();
  if (directInput) {
    const formatted = formatWireGuardEndpoint(directInput, port);
    if (formatted) return formatted;
  }
  if (node.isHub) {
    const roamingInput = roaming.endpoint.trim()
      ? (roaming.parsedEndpoint ?? roaming.endpoint.trim())
      : "";
    if (roamingInput) {
      const formatted = formatWireGuardEndpoint(roamingInput, port);
      if (formatted) return formatted;
    }
  }
  return null;
}

/** 列出无法直连的节点名称：直连要求每个节点都有可用公网 Endpoint（Hub 可回退漫游入口地址） */
export function getDirectClientEndpointIssues(state: {
  global: MeshGlobalConfig;
  roaming: MeshRoamingConfig;
  nodes: MeshNodeConfig[];
}): string[] {
  if (state.nodes.length === 0) {
    return ["尚未配置任何组网节点"];
  }
  return state.nodes
    .filter((node) => !formatNodeClientEndpoint(node, state.global, state.roaming))
    .map((node) => node.name || node.hostId);
}

/** 保存/下发/预览直连客户端配置前校验节点 Endpoint 完整性，缺失时抛出中文错误 */
export function assertDirectClientsConfigurable(state: {
  global: MeshGlobalConfig;
  roaming: MeshRoamingConfig;
  nodes: MeshNodeConfig[];
}): void {
  const issues = getDirectClientEndpointIssues(state);
  if (issues.length > 0) {
    throw new Error(
      `「与各节点直连」要求所有节点都配置公网可达的 Endpoint，以下节点缺少 Endpoint：${issues.join("、")}。`,
    );
  }
}

/** 追加一个 [Peer] 块（统一字段顺序，空字段自动省略） */
function appendClientPeer(
  lines: string[],
  peer: {
    comment: string;
    publicKey: string;
    presharedKey?: string;
    endpoint?: string;
    allowedIps: string[];
    keepalive?: number;
  },
): void {
  lines.push("");
  lines.push(`# ${peer.comment}`);
  lines.push("[Peer]");
  lines.push(`PublicKey = ${peer.publicKey}`);
  if (peer.presharedKey?.trim()) {
    lines.push(`PresharedKey = ${peer.presharedKey.trim()}`);
  }
  if (peer.endpoint) {
    lines.push(`Endpoint = ${peer.endpoint}`);
  }
  lines.push(`AllowedIPs = ${peer.allowedIps.join(", ")}`);
  if (peer.keepalive !== undefined && peer.keepalive > 0) {
    lines.push(`PersistentKeepalive = ${peer.keepalive}`);
  }
}

/**
 * 生成指定节点的 Mesh `/etc/wireguard/<global.interfaceName>.conf` 配置文件：
 * - 开启透明三层转发（保留访问者真实源 IP，默认不添加 MASQUERADE）
 * - 支持多站点全互联 Mesh
 * - 非 Hub 节点指向 Hub 的 Peer 自动放行漫游网段（或所有启用的漫游客户端 IP），实现外网客户端直达全网任意局域网
 * - 若漫游接口与 Mesh 接口同名（复用模式），则在 Hub 的 Mesh 配置中直接附加漫游客户端 Peer
 */
export function buildNodeWireGuardConfig(
  global: MeshGlobalConfig,
  roaming: MeshRoamingConfig,
  nodes: MeshNodeConfig[],
  clients: MeshClientConfig[],
  targetNode: MeshNodeConfig,
): string {
  const meshPrefix = extractCidrPrefix(global.meshCidr, 24);
  const listenPort = targetNode.listenPort || global.listenPort;
  const iface = global.interfaceName.trim() || "wg0";
  const lanDev = targetNode.remoteInterface.trim();
  const dedicatedRoaming = usesDedicatedRoamingInterface(global, roaming);

  const postUpCmds: string[] = ["sysctl -w net.ipv4.ip_forward=1 >/dev/null"];
  const postDownCmds: string[] = [];

  if (lanDev) {
    postUpCmds.push(
      `iptables -C FORWARD -i ${iface} -j ACCEPT 2>/dev/null || iptables -I FORWARD -i ${iface} -j ACCEPT`,
    );
    postUpCmds.push(
      `iptables -C FORWARD -o ${iface} -j ACCEPT 2>/dev/null || iptables -I FORWARD -o ${iface} -j ACCEPT`,
    );
    postDownCmds.push(`iptables -D FORWARD -i ${iface} -j ACCEPT 2>/dev/null || true`);
    postDownCmds.push(`iptables -D FORWARD -o ${iface} -j ACCEPT 2>/dev/null || true`);

    if (global.mssClamping) {
      postUpCmds.push(
        `iptables -t mangle -C FORWARD -o ${iface} -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu 2>/dev/null || iptables -t mangle -A FORWARD -o ${iface} -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu`,
      );
      postUpCmds.push(
        `iptables -t mangle -C FORWARD -i ${iface} -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu 2>/dev/null || iptables -t mangle -A FORWARD -i ${iface} -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu`,
      );
      postDownCmds.push(
        `iptables -t mangle -D FORWARD -o ${iface} -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu 2>/dev/null || true`,
      );
      postDownCmds.push(
        `iptables -t mangle -D FORWARD -i ${iface} -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu 2>/dev/null || true`,
      );
    }

    if (!global.preserveSourceIp) {
      postUpCmds.push(
        `iptables -t nat -C POSTROUTING -o ${lanDev} -j MASQUERADE 2>/dev/null || iptables -t nat -A POSTROUTING -o ${lanDev} -j MASQUERADE`,
      );
      postDownCmds.push(
        `iptables -t nat -D POSTROUTING -o ${lanDev} -j MASQUERADE 2>/dev/null || true`,
      );
    }
  }

  const lines: string[] = [
    `# Managed by Home Network Console — Node: ${targetNode.name}${targetNode.isHub ? " (Roaming Hub)" : ""}`,
    "[Interface]",
    `Address = ${stripCidrMask(targetNode.wgAddress)}/${meshPrefix}`,
    `ListenPort = ${listenPort}`,
    `PrivateKey = ${targetNode.privateKey}`,
    `MTU = ${global.mtu}`,
  ];

  for (const cmd of postUpCmds) {
    lines.push(`PostUp = ${cmd}`);
  }
  for (const cmd of postDownCmds) {
    lines.push(`PostDown = ${cmd}`);
  }

  const { relay: relayClients, direct: directClients } = partitionEnabledClients(clients);

  // 1. 生成其他 Mesh 节点 Peer
  for (const peer of nodes) {
    if (peer.hostId === targetNode.hostId) continue;

    const peerAllowed: Array<string | undefined> = [
      `${stripCidrMask(peer.wgAddress)}/32`,
      peer.lanCidr.trim() || undefined,
    ];

    // 若对端是漫游 Hub 且启用了漫游，则自动放行漫游网段（独立接口）或中继客户端 IP（复用接口）
    if (peer.isHub && roaming.enabled) {
      if (dedicatedRoaming && roaming.roamingCidr.trim()) {
        if (directClients.length > 0) {
          // 存在直连客户端时不能用整段 roamingCidr（会与直连客户端的 /32 重叠），改为逐个放行中继客户端
          for (const client of relayClients) {
            peerAllowed.push(`${stripCidrMask(client.wgAddress)}/32`);
          }
        } else {
          peerAllowed.push(roaming.roamingCidr.trim());
        }
      } else {
        // 复用接口：直连客户端在每个节点上都有独立 Peer，这里只放行中继客户端
        for (const client of relayClients) {
          peerAllowed.push(`${stripCidrMask(client.wgAddress)}/32`);
        }
      }
    }

    const peerPort = peer.listenPort || global.listenPort;
    lines.push("");
    lines.push(`# Mesh Node: ${peer.name}${peer.isHub ? " (Roaming Hub)" : ""}`);
    lines.push("[Peer]");
    lines.push(`PublicKey = ${peer.publicKey}`);
    lines.push(`AllowedIPs = ${dedupeCidrs(peerAllowed).join(", ")}`);
    const formattedPeerEndpoint = formatWireGuardEndpoint(
      peer.parsedEndpoint ?? peer.endpoint,
      peerPort,
    );
    if (formattedPeerEndpoint) {
      lines.push(`Endpoint = ${formattedPeerEndpoint}`);
    }
    if (global.persistentKeepalive > 0) {
      lines.push(`PersistentKeepalive = ${global.persistentKeepalive}`);
    }
  }

  // 2. 若复用同一接口且当前节点是漫游 Hub，写入启用的中继漫游客户端 Peer
  if (targetNode.isHub && roaming.enabled && !dedicatedRoaming) {
    for (const client of relayClients) {
      lines.push("");
      lines.push(`# Roaming Client: ${client.name}`);
      lines.push("[Peer]");
      lines.push(`PublicKey = ${client.publicKey}`);
      if (client.presharedKey?.trim()) {
        lines.push(`PresharedKey = ${client.presharedKey.trim()}`);
      }
      lines.push(`AllowedIPs = ${stripCidrMask(client.wgAddress)}/32`);
    }
  }

  // 3. 直连模式的漫游客户端：每个节点（含 Hub）的 wg0 直接作为其 Peer
  if (roaming.enabled) {
    for (const client of directClients) {
      appendClientPeer(lines, {
        comment: `Direct Roaming Client: ${client.name}`,
        publicKey: client.publicKey,
        presharedKey: client.presharedKey,
        allowedIps: [`${stripCidrMask(client.wgAddress)}/32`],
      });
    }
  }

  return `${lines.join("\n")}\n`;
}

/**
 * 当漫游使用独立接口（如 `wg-roam`）时，为漫游 Hub 节点生成独立的 `/etc/wireguard/<roaming.interfaceName>.conf`。
 */
export function buildHubRoamingWireGuardConfig(
  global: MeshGlobalConfig,
  roaming: MeshRoamingConfig,
  nodes: MeshNodeConfig[],
  clients: MeshClientConfig[],
): { interfaceName: string; hubNode: MeshNodeConfig; config: string } | null {
  if (!usesDedicatedRoamingInterface(global, roaming)) {
    return null;
  }

  const hubNode = nodes.find((n) => n.isHub) ?? nodes[0];
  if (!hubNode) return null;

  const iface = roaming.interfaceName.trim() || "wg-roam";
  const roamPrefix = extractCidrPrefix(roaming.roamingCidr, 24);
  const lanDev = hubNode.remoteInterface.trim();
  // 仅中继模式的客户端挂在 wg-roam 上；直连模式的客户端挂在各节点 wg0 上
  const { relay: relayClients } = partitionEnabledClients(clients);

  const postUpCmds: string[] = [
    "sysctl -w net.ipv4.ip_forward=1 >/dev/null",
    `iptables -C FORWARD -i ${iface} -j ACCEPT 2>/dev/null || iptables -I FORWARD -i ${iface} -j ACCEPT`,
    `iptables -C FORWARD -o ${iface} -j ACCEPT 2>/dev/null || iptables -I FORWARD -o ${iface} -j ACCEPT`,
  ];
  const postDownCmds: string[] = [
    `iptables -D FORWARD -i ${iface} -j ACCEPT 2>/dev/null || true`,
    `iptables -D FORWARD -o ${iface} -j ACCEPT 2>/dev/null || true`,
  ];

  if (global.mssClamping) {
    postUpCmds.push(
      `iptables -t mangle -C FORWARD -o ${iface} -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu 2>/dev/null || iptables -t mangle -A FORWARD -o ${iface} -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu`,
    );
    postUpCmds.push(
      `iptables -t mangle -C FORWARD -i ${iface} -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu 2>/dev/null || iptables -t mangle -A FORWARD -i ${iface} -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu`,
    );
    postDownCmds.push(
      `iptables -t mangle -D FORWARD -o ${iface} -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu 2>/dev/null || true`,
    );
    postDownCmds.push(
      `iptables -t mangle -D FORWARD -i ${iface} -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu 2>/dev/null || true`,
    );
  }

  if (lanDev && !global.preserveSourceIp) {
    postUpCmds.push(
      `iptables -t nat -C POSTROUTING -o ${lanDev} -j MASQUERADE 2>/dev/null || iptables -t nat -A POSTROUTING -o ${lanDev} -j MASQUERADE`,
    );
    postDownCmds.push(
      `iptables -t nat -D POSTROUTING -o ${lanDev} -j MASQUERADE 2>/dev/null || true`,
    );
  }

  const lines: string[] = [
    `# Managed by Home Network Console — Roaming Hub Interface (${hubNode.name})`,
    "[Interface]",
    `Address = ${stripCidrMask(roaming.hubAddress)}/${roamPrefix}`,
    `ListenPort = ${roaming.listenPort}`,
    `PrivateKey = ${hubNode.privateKey}`,
    `MTU = ${roaming.mtu}`,
  ];

  for (const cmd of postUpCmds) lines.push(`PostUp = ${cmd}`);
  for (const cmd of postDownCmds) lines.push(`PostDown = ${cmd}`);

  for (const client of relayClients) {
    lines.push("");
    lines.push(`# Roaming Client: ${client.name}`);
    lines.push("[Peer]");
    lines.push(`PublicKey = ${client.publicKey}`);
    if (client.presharedKey?.trim()) {
      lines.push(`PresharedKey = ${client.presharedKey.trim()}`);
    }
    lines.push(`AllowedIPs = ${stripCidrMask(client.wgAddress)}/32`);
  }

  return {
    interfaceName: iface,
    hubNode,
    config: `${lines.join("\n")}\n`,
  };
}

export type MeshClientConfigBuildResult = {
  config: string;
  hubNode: MeshNodeConfig;
  linkMode: MeshClientLinkMode;
  /** 客户端连接的对端节点：relay 仅 Hub；direct 为所有节点（Hub 优先） */
  peerNodes: MeshNodeConfig[];
};

/**
 * 生成外部漫游客户端（手机 / 平板 / 笔记本）的 WireGuard `.conf` 配置文本（可直接生成二维码扫码导入）。
 * - relay 模式：单 Peer 指向 Hub（独立漫游接口或复用接口）
 * - direct 模式：为每个节点生成一个 Peer，客户端与各节点直接建立隧道
 */
export function buildClientWireGuardConfig(
  global: MeshGlobalConfig,
  roaming: MeshRoamingConfig,
  nodes: MeshNodeConfig[],
  client: MeshClientConfig,
  allClients: MeshClientConfig[] = [],
): MeshClientConfigBuildResult {
  const hubNode = nodes.find((n) => n.isHub) ?? nodes[0];
  if (!hubNode) {
    throw new Error("请先在组网中至少配置一个节点并指定漫游 Hub。");
  }

  const dedicated = usesDedicatedRoamingInterface(global, roaming);
  const mtu = roaming.mtu || global.mtu;
  const keepalive = roaming.persistentKeepalive ?? global.persistentKeepalive;
  const dnsValue =
    client.dns.trim() ||
    roaming.defaultDns.trim() ||
    [hubNode.dnsPrimary, hubNode.dnsSecondary].filter(Boolean).join(", ");
  const linkMode = getClientLinkMode(client);
  const interfaceLines: string[] = [
    "[Interface]",
    `PrivateKey = ${client.privateKey}`,
    `Address = ${stripCidrMask(client.wgAddress)}/32`,
    ...(dnsValue ? [`DNS = ${dnsValue}`] : []),
    `MTU = ${mtu}`,
  ];

  if (linkMode === "direct") {
    const orderedNodes = [
      ...nodes.filter((n) => n.hostId === hubNode.hostId),
      ...nodes.filter((n) => n.hostId !== hubNode.hostId),
    ];
    const missingNodes: string[] = [];
    const otherClientCidrs = allClients
      .filter((c) => c.enabled && c.id !== client.id)
      .map((c) => `${stripCidrMask(c.wgAddress)}/32`);

    const lines: string[] = [
      `# Home Network Roaming Client: ${client.name} (Direct)`,
      ...interfaceLines,
    ];

    for (const node of orderedNodes) {
      const endpoint = formatNodeClientEndpoint(node, global, roaming);
      if (!endpoint) {
        missingNodes.push(node.name || node.hostId);
        continue;
      }
      const isHub = node.hostId === hubNode.hostId;
      const allowedIps = isHub
        ? client.routeMode === "all"
          ? ["0.0.0.0/0", "::/0"]
          : dedupeCidrs([
              `${stripCidrMask(node.wgAddress)}/32`,
              node.lanCidr,
              // 保留漫游客户端互访：独立接口走漫游网段（经 Hub），复用接口逐个放行其他客户端
              dedicated ? roaming.roamingCidr : undefined,
              ...(dedicated ? [] : otherClientCidrs),
              client.customAllowedIps,
            ])
        : dedupeCidrs([`${stripCidrMask(node.wgAddress)}/32`, node.lanCidr]);

      appendClientPeer(lines, {
        comment: `${isHub ? "Hub" : "Site"}: ${node.name}`,
        publicKey: node.publicKey,
        presharedKey: client.presharedKey,
        endpoint,
        allowedIps,
        keepalive,
      });
    }

    if (missingNodes.length > 0) {
      throw new Error(
        `「与各节点直连」要求所有节点都配置公网可达的 Endpoint，以下节点缺少 Endpoint：${missingNodes.join("、")}。`,
      );
    }

    return {
      config: `${lines.join("\n")}\n`,
      hubNode,
      linkMode,
      peerNodes: orderedNodes,
    };
  }

  const endpointInput = roaming.endpoint.trim()
    ? (roaming.parsedEndpoint ?? roaming.endpoint.trim())
    : (hubNode.parsedEndpoint ?? hubNode.endpoint.trim());
  const hubPort = dedicated ? roaming.listenPort : hubNode.listenPort || global.listenPort;
  const formattedEndpoint = formatWireGuardEndpoint(endpointInput, hubPort);
  if (!formattedEndpoint) {
    throw new Error(`漫游 Hub 节点「${hubNode.name}」及漫游配置均未填写公网接入地址（Endpoint）。`);
  }

  const allowedIps =
    client.routeMode === "all"
      ? ["0.0.0.0/0", "::/0"]
      : dedupeCidrs([
          dedicated ? roaming.roamingCidr : undefined,
          global.meshCidr,
          ...nodes.map((n) => n.lanCidr),
          client.customAllowedIps,
        ]);

  const lines: string[] = [
    `# Home Network Roaming Client: ${client.name}`,
    ...interfaceLines,
    "",
    `# Roaming Hub: ${hubNode.name}${dedicated ? ` (${roaming.interfaceName})` : ""}`,
    "[Peer]",
    `PublicKey = ${hubNode.publicKey}`,
    ...(client.presharedKey?.trim() ? [`PresharedKey = ${client.presharedKey.trim()}`] : []),
    `Endpoint = ${formattedEndpoint}`,
    `AllowedIPs = ${allowedIps.join(", ")}`,
    ...(keepalive > 0 ? [`PersistentKeepalive = ${keepalive}`] : []),
  ];

  return {
    config: `${lines.join("\n")}\n`,
    hubNode,
    linkMode,
    peerNodes: [hubNode],
  };
}

/**
 * 为每个站点的主路由器生成需要配置的静态路由指引，确保局域网设备双向透明直通（保留真实 IP）。
 */
export function buildRouterStaticRouteHints(
  global: MeshGlobalConfig,
  roaming: MeshRoamingConfig,
  nodes: MeshNodeConfig[],
): MeshRouterRouteHint[] {
  const dedicated = usesDedicatedRoamingInterface(global, roaming);

  return nodes.map((node) => {
    const otherLanCidrs = nodes
      .filter((other) => other.hostId !== node.hostId)
      .map((other) => other.lanCidr.trim())
      .filter(Boolean);

    const destinationCidrs = dedupeCidrs([
      global.meshCidr,
      dedicated ? roaming.roamingCidr : undefined,
      ...otherLanCidrs,
    ]);

    return {
      nodeName: node.name,
      routerGateway: node.routerGateway || "主路由器",
      nextHopIp: stripCidrMask(node.staticAddress) || node.wgAddress,
      destinationCidrs,
    };
  });
}

export type MeshRoamingHubPreview = {
  interfaceName: string;
  hubNodeName: string;
  config: string;
};

/** 构造统一返回给前端的组网状态、各节点配置预览、独立漫游接口预览及主路由指引 */
export function buildMeshApiPayload(state: {
  global: MeshGlobalConfig;
  roaming: MeshRoamingConfig;
  nodes: MeshNodeConfig[];
  clients: MeshClientConfig[];
}) {
  const nodeConfigs: Record<string, string> = {};
  for (const node of state.nodes) {
    nodeConfigs[node.hostId] = buildNodeWireGuardConfig(
      state.global,
      state.roaming,
      state.nodes,
      state.clients,
      node,
    );
  }
  const hubRoam = buildHubRoamingWireGuardConfig(
    state.global,
    state.roaming,
    state.nodes,
    state.clients,
  );
  const roamingHubConfig: MeshRoamingHubPreview | null = hubRoam
    ? {
        interfaceName: hubRoam.interfaceName,
        hubNodeName: hubRoam.hubNode.name,
        config: hubRoam.config,
      }
    : null;
  const routeHints = buildRouterStaticRouteHints(state.global, state.roaming, state.nodes);

  return {
    nodeConfigs,
    roamingHubConfig,
    routeHints,
    deployJob: getDeployJobState("mesh"),
    verifyJob: getDeployJobState("mesh:verify"),
    testJob: getDeployJobState("mesh:test"),
  };
}
