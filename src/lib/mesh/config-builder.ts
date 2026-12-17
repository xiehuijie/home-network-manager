import { getDeployJobState } from "../deploy/deploy-job-manager";
import { formatWireGuardEndpoint } from "./endpoint";
import type {
  MeshClientConfig,
  MeshGlobalConfig,
  MeshNodeConfig,
  MeshRoamingConfig,
  MeshRouterRouteHint,
} from "./types";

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

/** 判断漫游是否使用独立接口（与 Mesh 接口名不同） */
export function usesDedicatedRoamingInterface(
  global: MeshGlobalConfig,
  roaming: MeshRoamingConfig,
): boolean {
  if (!roaming.enabled) return false;
  const meshIface = global.interfaceName.trim() || "wg0";
  const roamIface = roaming.interfaceName.trim() || "wg-roam";
  return roamIface !== meshIface;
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

  const enabledClients = clients.filter((c) => c.enabled);

  // 1. 生成其他 Mesh 节点 Peer
  for (const peer of nodes) {
    if (peer.hostId === targetNode.hostId) continue;

    const peerAllowed: Array<string | undefined> = [
      `${stripCidrMask(peer.wgAddress)}/32`,
      peer.lanCidr.trim() || undefined,
    ];

    // 若对端是漫游 Hub 且启用了漫游，则自动放行漫游网段（独立接口）或客户端 IP（复用接口）
    if (peer.isHub && roaming.enabled) {
      if (dedicatedRoaming && roaming.roamingCidr.trim()) {
        peerAllowed.push(roaming.roamingCidr.trim());
      } else {
        for (const client of enabledClients) {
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

  // 2. 若复用同一接口且当前节点是漫游 Hub，写入所有启用的漫游客户端 Peer
  if (targetNode.isHub && roaming.enabled && !dedicatedRoaming) {
    for (const client of enabledClients) {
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
  const enabledClients = clients.filter((c) => c.enabled);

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

  for (const client of enabledClients) {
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

/**
 * 生成外部漫游客户端（手机 / 平板 / 笔记本）的 WireGuard `.conf` 配置文本（可直接生成二维码扫码导入）。
 */
export function buildClientWireGuardConfig(
  global: MeshGlobalConfig,
  roaming: MeshRoamingConfig,
  nodes: MeshNodeConfig[],
  client: MeshClientConfig,
): { config: string; hubNode: MeshNodeConfig } {
  const hubNode = nodes.find((n) => n.isHub) ?? nodes[0];
  if (!hubNode) {
    throw new Error("请先在组网中至少配置一个节点并指定漫游 Hub。");
  }

  const dedicated = usesDedicatedRoamingInterface(global, roaming);
  const endpointInput = roaming.endpoint.trim()
    ? (roaming.parsedEndpoint ?? roaming.endpoint.trim())
    : (hubNode.parsedEndpoint ?? hubNode.endpoint.trim());
  const hubPort = dedicated ? roaming.listenPort : hubNode.listenPort || global.listenPort;
  const formattedEndpoint = formatWireGuardEndpoint(endpointInput, hubPort);
  if (!formattedEndpoint) {
    throw new Error(`漫游 Hub 节点「${hubNode.name}」及漫游配置均未填写公网接入地址（Endpoint）。`);
  }

  const mtu = roaming.mtu || global.mtu;
  const keepalive = roaming.persistentKeepalive ?? global.persistentKeepalive;

  const allowedIps =
    client.routeMode === "all"
      ? ["0.0.0.0/0", "::/0"]
      : dedupeCidrs([
          dedicated ? roaming.roamingCidr : undefined,
          global.meshCidr,
          ...nodes.map((n) => n.lanCidr),
          client.customAllowedIps,
        ]);

  const dnsValue =
    client.dns.trim() ||
    roaming.defaultDns.trim() ||
    [hubNode.dnsPrimary, hubNode.dnsSecondary].filter(Boolean).join(", ");

  const lines: string[] = [
    `# Home Network Roaming Client: ${client.name}`,
    "[Interface]",
    `PrivateKey = ${client.privateKey}`,
    `Address = ${stripCidrMask(client.wgAddress)}/32`,
    ...(dnsValue ? [`DNS = ${dnsValue}`] : []),
    `MTU = ${mtu}`,
    "",
    `# Roaming Hub: ${hubNode.name}${dedicated ? ` (${roaming.interfaceName})` : ""}`,
    "[Peer]",
    `PublicKey = ${hubNode.publicKey}`,
    ...(client.presharedKey?.trim() ? [`PresharedKey = ${client.presharedKey.trim()}`] : []),
    `Endpoint = ${formattedEndpoint}`,
    `AllowedIPs = ${allowedIps.join(", ")}`,
    ...(keepalive > 0 ? [`PersistentKeepalive = ${keepalive}`] : []),
  ];

  return { config: `${lines.join("\n")}\n`, hubNode };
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
