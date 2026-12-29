export type MeshEndpointType = "ipv4" | "ipv6" | "domain";

export type MeshParsedEndpoint = {
  /** 归一化后的主机地址（不含方括号和端口） */
  host: string;
  /** 地址类型：IPv4 / IPv6 / 域名 */
  type: MeshEndpointType;
  /** 若输入中显式指定了端口则记录于此 */
  port?: number;
};

export type MeshGlobalConfig = {
  /** WireGuard 接口名，例如 wg0 */
  interfaceName: string;
  /** 虚拟 Mesh 网段（CIDR），例如 10.10.0.0/24 */
  meshCidr: string;
  /** 默认 UDP 监听端口，例如 51820 */
  listenPort: number;
  /** 隧道 MTU，例如 1380 */
  mtu: number;
  /** PersistentKeepalive 保活间隔（秒），例如 25 */
  persistentKeepalive: number;
  /** 保持访问者真实源 IP（透明转发，不做源地址 NAT / MASQUERADE） */
  preserveSourceIp: boolean;
  /** 自动在转发链启用 TCP MSS Clamping，避免跨隧道分片丢包 */
  mssClamping: boolean;
};

export type MeshRoamingConfig = {
  /** 是否启用外部漫游接入服务 */
  enabled: boolean;
  /** 漫游专用 WireGuard 接口名（如 wg-roam；若与 Mesh 接口名相同则复用同一接口） */
  interfaceName: string;
  /** 漫游虚拟网段（CIDR），例如 10.20.0.0/24 */
  roamingCidr: string;
  /** Hub 节点在漫游网段中的虚拟地址，例如 10.20.0.1 */
  hubAddress: string;
  /** 漫游服务 UDP 监听端口，例如 51821 */
  listenPort: number;
  /** 漫游公网接入地址（留空则默认使用漫游 Hub 节点的 Endpoint） */
  endpoint: string;
  /** 保存时解析并校验后的结构化漫游入口地址 */
  parsedEndpoint?: MeshParsedEndpoint;
  /** 漫游隧道 MTU，例如 1380 */
  mtu: number;
  /** 客户端 PersistentKeepalive（秒），例如 25 */
  persistentKeepalive: number;
  /** 客户端默认 DNS（留空则回退 Hub 系统 DNS） */
  defaultDns: string;
};

export type MeshNodeConfig = {
  /** 关联的 SSH 主机 ID */
  hostId: string;
  /** 节点展示名 */
  name: string;
  /** 是否为漫游 Hub 主节点（负责接收外网手机/平板等客户端接入） */
  isHub: boolean;
  /** 节点对外暴露的公网域名或公网 IP（例如 ddns-hz.geek213.cn 或 IPv6） */
  endpoint: string;
  /** 保存时解析并校验后的结构化 Endpoint，供 WireGuard 配置模板安全拼接 */
  parsedEndpoint?: MeshParsedEndpoint;
  /** 可选覆盖全局监听端口 */
  listenPort?: number;
  /** 远端物理网卡名称，例如 ens3 / eth0 */
  remoteInterface: string;
  /** 节点在 Mesh 网段中的 WireGuard IP，例如 10.10.0.1 */
  wgAddress: string;
  /** 该节点所代理的本地局域网网段，例如 192.168.10.0/24 */
  lanCidr: string;
  /** 本地局域网主路由器网关，例如 192.168.10.1 */
  routerGateway: string;
  /** 该节点在本地局域网的静态 IP/掩码，例如 192.168.10.10/24 */
  staticAddress: string;
  /** 系统主 DNS */
  dnsPrimary: string;
  /** 系统备 DNS */
  dnsSecondary: string;
  /** WireGuard 私钥（Base64 32 字节） */
  privateKey: string;
  /** WireGuard 公钥（Base64 32 字节） */
  publicKey: string;
};

export type MeshClientRouteMode = "lan" | "all";

/** 漫游客户端组网方式：relay（仅经 Hub 转发）| direct（与各节点直连） */
export type MeshClientLinkMode = "relay" | "direct";

export type MeshClientConfig = {
  id: string;
  name: string;
  enabled: boolean;
  /** 客户端在 Mesh 网段中的固定 IP，例如 10.10.0.101 */
  wgAddress: string;
  /** 客户端接入后使用的 DNS（逗号分隔） */
  dns: string;
  /** 路由模式：lan（仅回连 Mesh + 所有站点局域网）| all（全局流量走 Hub） */
  routeMode: MeshClientRouteMode;
  /** 组网方式：relay（仅经 Hub 转发，缺省）| direct（与各节点直连） */
  linkMode?: MeshClientLinkMode;
  /** 可选额外自定义 AllowedIPs（逗号分隔） */
  customAllowedIps?: string;
  privateKey: string;
  publicKey: string;
  presharedKey?: string;
  createdAt: string;
  updatedAt: string;
};

export type MeshNodeCapability = {
  hostId: string;
  ok: boolean;
  checkedAt: string;
  sshReachable: boolean;
  canElevate: boolean;
  wgInstalled: boolean;
  wgVersion?: string;
  wgQuickInstalled: boolean;
  kernelModuleReady: boolean;
  ipForwardEnabled: boolean;
  currentWgActive: boolean;
  detectedInterface?: string;
  detectedStaticAddress?: string;
  detectedGateway?: string;
  detectedLanCidr?: string;
  detectedDns?: string[];
  message: string;
  error?: string;
};

import type { DeployHistoryEntry } from "../deploy/history-types";

export type MeshNodeDeployResult = {
  hostId: string;
  nodeName: string;
  ok: boolean;
  deployedAt: string;
  log: string;
  error?: string;
};

export type MeshPingCheckItem = {
  fromHostId: string;
  fromName: string;
  toHostId: string;
  toName: string;
  targetType: "tunnel" | "lan" | "roaming";
  targetIp: string;
  ok: boolean;
  latencyMs?: number;
  packetLoss?: string;
  error?: string;
};

export type MeshNodeRuntimePeer = {
  publicKey: string;
  label?: string;
  endpoint?: string;
  latestHandshakeSec?: number;
  rxBytes: number;
  txBytes: number;
};

export type MeshRoamingInterfaceRuntime = {
  interfaceName: string;
  active: boolean;
  listenPort?: number;
  peers: MeshNodeRuntimePeer[];
  error?: string;
};

export type MeshNodeRuntimeStatus = {
  hostId: string;
  nodeName: string;
  interfaceName: string;
  active: boolean;
  listenPort?: number;
  peers: MeshNodeRuntimePeer[];
  /** 若该节点是 Hub 且启用了独立漫游接口（如 wg-roam），记录漫游接口运行态 */
  roamingInterface?: MeshRoamingInterfaceRuntime;
  error?: string;
};

export type MeshRoamingNodeLatency = {
  fromHostId: string;
  fromName: string;
  isHub: boolean;
  ok: boolean;
  latencyMs?: number;
  packetLoss?: string;
  error?: string;
  /** 直连模式下该节点与客户端的链路运行态（relay 模式仅 Hub 有值） */
  endpoint?: string;
  latestHandshakeSec?: number;
  handshakeOnline?: boolean;
  rxBytes?: number;
  txBytes?: number;
};

export type MeshRoamingClientStatus = {
  clientId: string;
  name: string;
  wgAddress: string;
  routeMode: MeshClientRouteMode;
  /** 组网方式（旧报告可能缺省，按客户端配置兜底） */
  linkMode?: MeshClientLinkMode;
  endpoint?: string;
  latestHandshakeSec?: number;
  rxBytes: number;
  txBytes: number;
  /** WireGuard 握手是否活跃（默认 300 秒内有握手） */
  handshakeOnline: boolean;
  /** 是否至少有一台节点能 Ping 通该漫游设备 */
  reachable: boolean;
  /** 各站点节点到该漫游设备的 Ping 延迟探测结果 */
  nodeLatencies: MeshRoamingNodeLatency[];
};

export type MeshConnectivityReport = {
  testedAt: string;
  overallOk: boolean;
  pings: MeshPingCheckItem[];
  nodes: MeshNodeRuntimeStatus[];
  /** 各已启用漫游设备的握手状态、流量与各节点到漫游设备的延迟汇总 */
  roamingClients?: MeshRoamingClientStatus[];
};

export type MeshRouterRouteHint = {
  nodeName: string;
  routerGateway: string;
  nextHopIp: string;
  destinationCidrs: string[];
};

export type MeshWorkspaceState = {
  version: number;
  global: MeshGlobalConfig;
  roaming: MeshRoamingConfig;
  nodes: MeshNodeConfig[];
  clients: MeshClientConfig[];
  /** 后端缓存的各节点能力校验结果（hostId -> capability） */
  capabilities: Record<string, MeshNodeCapability>;
  /** 最近一次配置下发结果 */
  lastDeploy?: {
    deployedAt: string;
    overallOk: boolean;
    results: MeshNodeDeployResult[];
  };
  /** 历次配置下发归档记录（含时间、结果与当时配置文件快照） */
  deployHistory?: DeployHistoryEntry[];
  /** 最近一次全网互联互通测试报告 */
  lastTest?: MeshConnectivityReport;
  updatedAt: string;
};
