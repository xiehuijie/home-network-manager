import { formatBytesShort } from "../format";
import { getClientLinkMode } from "./client-link";
import { summarizeRoamingClients } from "./roaming-status";
import type {
  MeshClientConfig,
  MeshClientLinkMode,
  MeshClientRouteMode,
  MeshConnectivityReport,
  MeshNodeConfig,
  MeshPingCheckItem,
  MeshRoamingClientStatus,
  MeshRoamingNodeLatency,
} from "./types";

export type TopologyViewMode = "all" | "sites" | "roaming";
export type TopologyStatus = "testing" | "ok" | "degraded" | "error" | "idle";
export type TopologyEdgeKind = "site-link" | "relay-link" | "direct-link";

export type TopologySiteNodeData = {
  kind: "site";
  hostId: string;
  name: string;
  isHub: boolean;
  wgAddress: string;
  lanCidr: string;
  endpoint: string;
  interfaceName: string;
  listenPort?: number;
  active: boolean | null;
  roamingInterfaceName?: string;
  roamingActive?: boolean;
  roamingListenPort?: number;
  totalRx: number;
  totalTx: number;
  error?: string;
};

export type TopologyClientNodeData = {
  kind: "client";
  clientId: string;
  name: string;
  wgAddress: string;
  linkMode: MeshClientLinkMode;
  routeMode: MeshClientRouteMode;
  handshakeOnline: boolean;
  reachable: boolean;
  handshakeText: string;
  latestHandshakeSec?: number;
  endpoint?: string;
  rxBytes: number;
  txBytes: number;
  reachableNodeCount: number;
  totalNodeCount: number;
  nodeLatencies: MeshRoamingNodeLatency[];
  stale: boolean;
};

export type TopologyNode =
  | { id: string; kind: "site"; data: TopologySiteNodeData; matched: boolean }
  | { id: string; kind: "client"; data: TopologyClientNodeData; matched: boolean };

export type TopologyEdge = {
  id: string;
  source: string;
  target: string;
  kind: TopologyEdgeKind;
  status: TopologyStatus;
  primaryLabel: string;
  secondaryLabel?: string;
  tooltip: string;
  latencyMs?: number;
  rxBytes?: number;
  txBytes?: number;
  routeText?: string;
};

export type TopologySummary = {
  activeNodeCount: number;
  totalNodes: number;
  passedSitePings: number;
  totalSitePings: number;
  avgTunnelMs?: number;
  onlineRoamingCount: number;
  clientCount: number;
  avgRoamingMs?: number;
};

export type TopologyFocusPath = {
  nodes: Set<string>;
  edges: Set<string>;
  chain: string[];
  routeText?: string;
};

export type TopologyModel = {
  nodes: TopologyNode[];
  edges: TopologyEdge[];
  summary: TopologySummary;
  hasStaleClient: boolean;
};

export type BuildTopologyInput = {
  nodes: MeshNodeConfig[];
  clients: MeshClientConfig[];
  report: MeshConnectivityReport | null;
  dedicatedRoaming: boolean;
  interfaceName: string;
  viewMode: TopologyViewMode;
  onlyOnlineRoaming: boolean;
  showSiteLinks: boolean;
  search: string;
  testing: boolean;
};

export function formatHandshake(sec: number | undefined): string {
  if (sec === undefined) return "待连入";
  if (sec < 60) return `${sec} 秒前`;
  if (sec < 3600) return `${Math.floor(sec / 60)} 分钟前`;
  return `${Math.floor(sec / 3600)} 小时前`;
}

function stripMask(ipOrCidr: string): string {
  return ipOrCidr.trim().split("/")[0] ?? ipOrCidr.trim();
}

function avgLatency(list: MeshPingCheckItem[]): number | undefined {
  const vals = list.map((p) => p.latencyMs).filter((v): v is number => v !== undefined);
  if (vals.length === 0) return undefined;
  return vals.reduce((s, v) => s + v, 0) / vals.length;
}

function latencyLabel(ms: number | undefined): string {
  return ms !== undefined ? `${ms.toFixed(1)} ms` : "已连通";
}

function trafficLabel(rxBytes: number, txBytes: number): string | undefined {
  if (rxBytes <= 0 && txBytes <= 0) return undefined;
  return `↓${formatBytesShort(rxBytes)} / ↑${formatBytesShort(txBytes)}`;
}

function buildSiteLinkEdge(
  a: MeshNodeConfig,
  b: MeshNodeConfig,
  pings: MeshPingCheckItem[],
  peerTraffic: (
    fromHostId: string,
    toPubKey: string,
  ) => { rxBytes: number; txBytes: number } | undefined,
  testing: boolean,
): TopologyEdge {
  const sorted = nodesSortHubFirst([a, b]);
  const first = sorted[0];
  const second = sorted[1];
  const pairPings = pings.filter(
    (p) =>
      p.targetType !== "roaming" &&
      ((p.fromHostId === first.hostId && p.toHostId === second.hostId) ||
        (p.fromHostId === second.hostId && p.toHostId === first.hostId)),
  );

  let status: TopologyStatus = "idle";
  let primaryLabel = "待测试";
  let latencyMs: number | undefined;

  if (testing) {
    status = "testing";
    primaryLabel = "测速中…";
  } else if (pairPings.length > 0) {
    const allOk = pairPings.every((p) => p.ok);
    const anyOk = pairPings.some((p) => p.ok);
    const tunnelAvg = avgLatency(pairPings.filter((p) => p.targetType === "tunnel" && p.ok));
    const lanAvg = avgLatency(pairPings.filter((p) => p.targetType === "lan" && p.ok));
    if (allOk) {
      status = "ok";
      latencyMs =
        tunnelAvg !== undefined && lanAvg !== undefined && tunnelAvg < 0.5 && lanAvg >= 1
          ? lanAvg
          : (tunnelAvg ?? lanAvg);
      primaryLabel = latencyMs !== undefined ? `${latencyMs.toFixed(1)} ms` : "已连通";
    } else if (anyOk) {
      status = "degraded";
      latencyMs = avgLatency(pairPings.filter((p) => p.ok));
      primaryLabel = latencyMs !== undefined ? `部分连通 · ${latencyMs.toFixed(1)} ms` : "部分连通";
    } else {
      status = "error";
      primaryLabel = "不可达";
    }
  }

  const peerAB = peerTraffic(a.hostId, b.publicKey);
  const peerBA = peerTraffic(b.hostId, a.publicKey);
  const rxBytes = peerAB?.rxBytes ?? peerBA?.txBytes ?? 0;
  const txBytes = peerAB?.txBytes ?? peerBA?.rxBytes ?? 0;
  const traffic = trafficLabel(rxBytes, txBytes);

  const tooltipLines = pairPings.map(
    (p) =>
      `${p.fromName} → ${p.toName} [${p.targetType === "tunnel" ? "隧道" : "LAN"} ${p.targetIp}]: ${
        p.ok
          ? p.latencyMs !== undefined
            ? `${p.latencyMs.toFixed(1)} ms`
            : "OK"
          : (p.error ?? "超时")
      }`,
  );
  if (traffic) tooltipLines.push(`隧道累计流量: ${traffic}`);

  return {
    id: `site-${first.hostId}-${second.hostId}`,
    source: first.hostId,
    target: second.hostId,
    kind: "site-link",
    status,
    primaryLabel,
    secondaryLabel: traffic,
    tooltip: tooltipLines.join("\n"),
    latencyMs,
    rxBytes,
    txBytes,
  };
}

function nodesSortHubFirst(nodes: MeshNodeConfig[]): MeshNodeConfig[] {
  return [...nodes].sort((a, b) => Number(b.isHub) - Number(a.isHub));
}

function buildRelayEdge(
  hubNode: MeshNodeConfig,
  status: MeshRoamingClientStatus,
  clientNodeId: string,
  testing: boolean,
): TopologyEdge {
  const hubLatency = status.nodeLatencies.find((l) => l.fromHostId === hubNode.hostId);
  let edgeStatus: TopologyStatus;
  let primaryLabel: string;

  if (testing) {
    edgeStatus = "testing";
    primaryLabel = "测速中…";
  } else if (hubLatency?.ok) {
    edgeStatus = "ok";
    primaryLabel = latencyLabel(hubLatency.latencyMs);
  } else if (status.handshakeOnline) {
    edgeStatus = "degraded";
    primaryLabel = "已握手 · 禁Ping";
  } else if (status.reachable) {
    edgeStatus = "error";
    primaryLabel = "转发不可达";
  } else {
    edgeStatus = "idle";
    primaryLabel = formatHandshake(status.latestHandshakeSec);
  }

  const traffic = trafficLabel(status.rxBytes, status.txBytes);
  const tooltipLines = [
    `${hubNode.name} (Hub 直连) → ${status.name} (${status.wgAddress})`,
    `延迟: ${
      hubLatency?.ok
        ? hubLatency.latencyMs !== undefined
          ? `${hubLatency.latencyMs.toFixed(1)} ms${hubLatency.packetLoss ? ` · 丢包 ${hubLatency.packetLoss}` : ""}`
          : "连通"
        : (hubLatency?.error ?? "不可达/离线")
    }`,
  ];
  if (traffic) tooltipLines.push(`漫游累计流量: ${traffic}`);
  if (status.endpoint) tooltipLines.push(`对端公网: ${status.endpoint}`);

  return {
    id: `relay-${hubNode.hostId}-${status.clientId}`,
    source: hubNode.hostId,
    target: clientNodeId,
    kind: "relay-link",
    status: edgeStatus,
    primaryLabel,
    secondaryLabel: traffic,
    tooltip: tooltipLines.join("\n"),
    latencyMs: hubLatency?.latencyMs,
    rxBytes: status.rxBytes,
    txBytes: status.txBytes,
    routeText: "经 Hub 转发",
  };
}

function buildDirectEdge(
  node: MeshNodeConfig,
  status: MeshRoamingClientStatus,
  clientNodeId: string,
  testing: boolean,
): TopologyEdge {
  const nl = status.nodeLatencies.find((l) => l.fromHostId === node.hostId);
  let edgeStatus: TopologyStatus;
  let primaryLabel: string;

  if (testing) {
    edgeStatus = "testing";
    primaryLabel = "测速中…";
  } else if (nl?.ok) {
    edgeStatus = "ok";
    primaryLabel = latencyLabel(nl.latencyMs);
  } else if (nl?.handshakeOnline) {
    edgeStatus = "degraded";
    primaryLabel = "已握手 · 禁Ping";
  } else if (status.reachable) {
    edgeStatus = "error";
    primaryLabel = "直连不可达";
  } else {
    edgeStatus = "idle";
    primaryLabel = "未接入";
  }

  const rxBytes = nl?.rxBytes ?? 0;
  const txBytes = nl?.txBytes ?? 0;
  const traffic = trafficLabel(rxBytes, txBytes);
  const peerEndpoint = nl?.endpoint ?? status.endpoint;
  const tooltipLines = [
    `${node.name} (直连) → ${status.name} (${status.wgAddress})`,
    `延迟: ${
      nl?.ok
        ? nl.latencyMs !== undefined
          ? `${nl.latencyMs.toFixed(1)} ms${nl.packetLoss ? ` · 丢包 ${nl.packetLoss}` : ""}`
          : "连通"
        : nl?.handshakeOnline
          ? "握手活跃但 Ping 超时"
          : (nl?.error ?? "不可达/离线")
    }`,
  ];
  if (traffic) tooltipLines.push(`直连累计流量: ${traffic}`);
  if (peerEndpoint) tooltipLines.push(`客户端公网: ${peerEndpoint}`);

  return {
    id: `direct-${node.hostId}-${status.clientId}`,
    source: node.hostId,
    target: clientNodeId,
    kind: "direct-link",
    status: edgeStatus,
    primaryLabel,
    secondaryLabel: traffic,
    tooltip: tooltipLines.join("\n"),
    latencyMs: nl?.latencyMs,
    rxBytes,
    txBytes,
    routeText: "直连",
  };
}

function fallbackClientStatus(
  client: MeshClientConfig,
  sortedNodes: MeshNodeConfig[],
): MeshRoamingClientStatus {
  return {
    clientId: client.id,
    name: client.name,
    wgAddress: stripMask(client.wgAddress),
    routeMode: client.routeMode,
    linkMode: getClientLinkMode(client),
    rxBytes: 0,
    txBytes: 0,
    handshakeOnline: false,
    reachable: false,
    nodeLatencies: sortedNodes.map((n) => ({
      fromHostId: n.hostId,
      fromName: n.name,
      isHub: n.isHub,
      ok: false,
    })),
  };
}

function resolveClientStatuses(
  sortedNodes: MeshNodeConfig[],
  enabledClients: MeshClientConfig[],
  report: MeshConnectivityReport | null,
  dedicatedRoaming: boolean,
): {
  statuses: MeshRoamingClientStatus[];
  reportClientById: Map<string, MeshRoamingClientStatus>;
} {
  const pings = report?.pings ?? [];
  // 旧报告可能缺少 roamingClients 字段：用报告内的节点运行态现场汇总兜底
  const reportClientList: MeshRoamingClientStatus[] =
    report?.roamingClients ??
    (report
      ? summarizeRoamingClients(sortedNodes, enabledClients, report.nodes, dedicatedRoaming, pings)
      : []);
  const reportClientById = new Map(reportClientList.map((c) => [c.clientId, c]));
  const statuses = enabledClients.map((client) => {
    const fromReport = reportClientById.get(client.id);
    if (!fromReport) return fallbackClientStatus(client, sortedNodes);
    return {
      ...fallbackClientStatus(client, sortedNodes),
      ...fromReport,
      linkMode: getClientLinkMode(client),
    };
  });
  return { statuses, reportClientById };
}

/** 列出所有已启用漫游客户端的运行态（供明细表格等 UI 直接使用） */
export function listEnabledClientStatuses(input: {
  nodes: MeshNodeConfig[];
  clients: MeshClientConfig[];
  report: MeshConnectivityReport | null;
  dedicatedRoaming: boolean;
}): MeshRoamingClientStatus[] {
  const sortedNodes = nodesSortHubFirst(input.nodes);
  const enabledClients = input.clients.filter((c) => c.enabled);
  return resolveClientStatuses(sortedNodes, enabledClients, input.report, input.dedicatedRoaming)
    .statuses;
}

export function buildTopologyModel(input: BuildTopologyInput): TopologyModel {
  const {
    nodes,
    clients,
    report,
    dedicatedRoaming,
    interfaceName,
    viewMode,
    onlyOnlineRoaming,
    showSiteLinks,
    search,
    testing,
  } = input;

  const sortedNodes = nodesSortHubFirst(nodes);
  const hubNode = sortedNodes.find((n) => n.isHub) ?? sortedNodes[0];
  const pings = report?.pings ?? [];
  const runtimeByHost = new Map((report?.nodes ?? []).map((n) => [n.hostId, n]));
  const runtimeSummaryByHost = new Map<string, { totalRx: number; totalTx: number }>();
  for (const runtime of report?.nodes ?? []) {
    const mainPeers = runtime.peers;
    const roamPeers = runtime.roamingInterface?.peers ?? [];
    const totalRx = [...mainPeers, ...roamPeers].reduce((sum, p) => sum + p.rxBytes, 0);
    const totalTx = [...mainPeers, ...roamPeers].reduce((sum, p) => sum + p.txBytes, 0);
    runtimeSummaryByHost.set(runtime.hostId, { totalRx, totalTx });
  }
  const peerTraffic = (fromHostId: string, toPubKey: string) =>
    runtimeByHost.get(fromHostId)?.peers.find((p) => p.publicKey === toPubKey);

  const enabledClients = clients.filter((c) => c.enabled);
  const { statuses: clientStatuses, reportClientById } = resolveClientStatuses(
    sortedNodes,
    enabledClients,
    report,
    dedicatedRoaming,
  );
  const isClientStale = (client: MeshClientConfig): boolean => {
    if (!report) return true;
    if (new Date(report.testedAt).getTime() < new Date(client.updatedAt).getTime()) return true;
    const entry = reportClientById.get(client.id);
    if (entry?.linkMode !== undefined && entry.linkMode !== getClientLinkMode(client)) return true;
    return false;
  };

  const searchQuery = search.trim().toLowerCase();
  const matchesSearch = (name: string, wgAddress: string, lanCidr?: string): boolean => {
    if (!searchQuery) return false;
    return (
      name.toLowerCase().includes(searchQuery) ||
      wgAddress.toLowerCase().includes(searchQuery) ||
      (lanCidr ?? "").toLowerCase().includes(searchQuery)
    );
  };

  const visibleClientStatuses =
    viewMode === "sites"
      ? []
      : onlyOnlineRoaming
        ? clientStatuses.filter((c) => c.reachable || c.handshakeOnline)
        : clientStatuses;

  // 1. 节点
  const modelNodes: TopologyNode[] = [];
  for (const node of sortedNodes) {
    const rt = runtimeByHost.get(node.hostId);
    const totals = runtimeSummaryByHost.get(node.hostId);
    modelNodes.push({
      id: node.hostId,
      kind: "site",
      matched: matchesSearch(node.name, node.wgAddress, node.lanCidr),
      data: {
        kind: "site",
        hostId: node.hostId,
        name: node.name,
        isHub: node.isHub,
        wgAddress: node.wgAddress,
        lanCidr: node.lanCidr,
        endpoint: node.endpoint,
        interfaceName: rt?.interfaceName ?? interfaceName,
        listenPort: rt?.listenPort,
        active: rt ? rt.active : null,
        roamingInterfaceName: rt?.roamingInterface?.interfaceName,
        roamingActive: rt?.roamingInterface?.active,
        roamingListenPort: rt?.roamingInterface?.listenPort,
        totalRx: totals?.totalRx ?? 0,
        totalTx: totals?.totalTx ?? 0,
        error: rt?.error ?? rt?.roamingInterface?.error,
      },
    });
  }
  for (const status of visibleClientStatuses) {
    const source = enabledClients.find((c) => c.id === status.clientId);
    const clientNodeId = `client-${status.clientId}`;
    modelNodes.push({
      id: clientNodeId,
      kind: "client",
      matched: matchesSearch(status.name, status.wgAddress),
      data: {
        kind: "client",
        clientId: status.clientId,
        name: status.name,
        wgAddress: status.wgAddress,
        linkMode: getClientLinkMode(source),
        routeMode: status.routeMode,
        handshakeOnline: status.handshakeOnline,
        reachable: status.reachable,
        handshakeText: formatHandshake(status.latestHandshakeSec),
        latestHandshakeSec: status.latestHandshakeSec,
        endpoint: status.endpoint,
        rxBytes: status.rxBytes,
        txBytes: status.txBytes,
        reachableNodeCount: status.nodeLatencies.filter((l) => l.ok).length,
        totalNodeCount: nodes.length,
        nodeLatencies: status.nodeLatencies,
        stale: source ? isClientStale(source) : true,
      },
    });
  }

  const visibleNodeIds = new Set(modelNodes.map((n) => n.id));

  // 2. 边
  const modelEdges: TopologyEdge[] = [];

  if (viewMode !== "roaming" && showSiteLinks) {
    for (let i = 0; i < sortedNodes.length; i += 1) {
      for (let j = i + 1; j < sortedNodes.length; j += 1) {
        modelEdges.push(
          buildSiteLinkEdge(sortedNodes[i], sortedNodes[j], pings, peerTraffic, testing),
        );
      }
    }
  }

  if (hubNode) {
    for (const status of visibleClientStatuses) {
      const source = enabledClients.find((c) => c.id === status.clientId);
      const linkMode = source ? getClientLinkMode(source) : "relay";
      const clientNodeId = `client-${status.clientId}`;
      if (linkMode === "direct") {
        for (const node of sortedNodes) {
          modelEdges.push(buildDirectEdge(node, status, clientNodeId, testing));
        }
      } else {
        modelEdges.push(buildRelayEdge(hubNode, status, clientNodeId, testing));
      }
    }
  }

  const edges = modelEdges.filter(
    (e) => visibleNodeIds.has(e.source) && visibleNodeIds.has(e.target),
  );

  // 3. 摘要统计（基于配置与最近测试报告，不随视图过滤变化）
  const activeNodeCount = (report?.nodes ?? []).filter((n) => n.active).length;
  const sitePings = pings.filter((p) => p.targetType !== "roaming");
  const passedSitePings = sitePings.filter((p) => p.ok);
  const tunnelLatencies = passedSitePings
    .filter((p) => p.targetType === "tunnel" && p.latencyMs !== undefined)
    .map((p) => p.latencyMs as number);
  const avgTunnelMs =
    tunnelLatencies.length > 0
      ? tunnelLatencies.reduce((s, v) => s + v, 0) / tunnelLatencies.length
      : undefined;
  const onlineRoamingCount = clientStatuses.filter((c) => c.reachable || c.handshakeOnline).length;
  const roamingLatencies = pings
    .filter((p) => p.targetType === "roaming" && p.ok && p.latencyMs !== undefined)
    .map((p) => p.latencyMs as number);
  const avgRoamingMs =
    roamingLatencies.length > 0
      ? roamingLatencies.reduce((s, v) => s + v, 0) / roamingLatencies.length
      : undefined;

  return {
    nodes: modelNodes,
    edges,
    hasStaleClient: enabledClients.some(isClientStale),
    summary: {
      activeNodeCount,
      totalNodes: nodes.length,
      passedSitePings: passedSitePings.length,
      totalSitePings: sitePings.length,
      avgTunnelMs,
      onlineRoamingCount,
      clientCount: enabledClients.length,
      avgRoamingMs,
    },
  };
}

/** 计算聚焦高亮子图与面包屑链路（聚焦节点 + 与其直接相连的边与对端节点） */
export function findFocusPath(
  model: TopologyModel,
  focusId: string | null | undefined,
): TopologyFocusPath | null {
  if (!focusId) return null;
  const node = model.nodes.find((n) => n.id === focusId);
  if (!node) return null;

  const connectedEdges = model.edges.filter((e) => e.source === focusId || e.target === focusId);
  const nodes = new Set<string>([focusId]);
  for (const edge of connectedEdges) {
    nodes.add(edge.source);
    nodes.add(edge.target);
  }

  const hub = model.nodes.find((n) => n.kind === "site" && n.data.isHub);
  const chain: string[] = [];
  let routeText: string | undefined;

  if (node.kind === "site") {
    if (node.data.isHub) {
      chain.push(node.data.name);
    } else {
      if (hub) chain.push(hub.data.name);
      chain.push(node.data.name);
    }
  } else if (node.data.linkMode === "direct") {
    if (hub) chain.push(hub.data.name);
    chain.push(node.data.name);
    routeText = `直连 ${node.data.totalNodeCount} 个节点`;
  } else {
    if (hub) chain.push(hub.data.name);
    chain.push(node.data.name);
    routeText = "经 Hub 转发";
  }

  return {
    nodes,
    edges: new Set(connectedEdges.map((e) => e.id)),
    chain,
    routeText,
  };
}
