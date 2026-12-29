import { primarySshEndpoint } from "../ssh/endpoints";
import { randomUUID } from "node:crypto";

import {
  appendDeployHistory,
  createDeployHistoryEntry,
  type ConfigFileSnapshot,
} from "../deploy/history-types";
import { getSshHostRecord } from "../ssh/store";
import { JsonFileStore } from "../storage/json-store";
import { DATA_FILES } from "../storage/registry";

import { getClientLinkMode } from "./client-link";
import {
  assertDirectClientsConfigurable,
  stripCidrMask,
  usesDedicatedRoamingInterface,
} from "./config-builder";
import { generateWireGuardKeyPair, generateWireGuardPresharedKey } from "./crypto";
import { parseMeshEndpoint, tryParseMeshEndpoint } from "./endpoint";
import type {
  MeshClientConfig,
  MeshClientLinkMode,
  MeshClientRouteMode,
  MeshConnectivityReport,
  MeshGlobalConfig,
  MeshNodeCapability,
  MeshNodeConfig,
  MeshNodeDeployResult,
  MeshRoamingConfig,
  MeshWorkspaceState,
} from "./types";

const DEFAULT_GLOBAL_CONFIG: MeshGlobalConfig = {
  interfaceName: "wg0",
  meshCidr: "10.10.0.0/24",
  listenPort: 51820,
  mtu: 1380,
  persistentKeepalive: 25,
  preserveSourceIp: true,
  mssClamping: true,
};

const DEFAULT_ROAMING_CONFIG: MeshRoamingConfig = {
  enabled: true,
  interfaceName: "wg-roam",
  roamingCidr: "10.20.0.0/24",
  hubAddress: "10.20.0.1",
  listenPort: 51821,
  endpoint: "",
  mtu: 1380,
  persistentKeepalive: 25,
  defaultDns: "223.5.5.5",
};

function createDefaultWorkspace(): MeshWorkspaceState {
  return {
    version: 1,
    global: { ...DEFAULT_GLOBAL_CONFIG },
    roaming: { ...DEFAULT_ROAMING_CONFIG },
    nodes: [],
    clients: [],
    capabilities: {},
    updatedAt: new Date().toISOString(),
  };
}

const meshStore = new JsonFileStore<MeshWorkspaceState>({
  filename: DATA_FILES.wireguardMesh,
  createDefault: createDefaultWorkspace,
  normalize: (raw) => {
    const parsed = (raw && typeof raw === "object" ? raw : {}) as Partial<MeshWorkspaceState>;
    return {
      version: typeof parsed.version === "number" ? parsed.version : 1,
      global: { ...DEFAULT_GLOBAL_CONFIG, ...parsed.global },
      roaming: { ...DEFAULT_ROAMING_CONFIG, ...parsed.roaming },
      nodes: Array.isArray(parsed.nodes) ? parsed.nodes : [],
      clients: Array.isArray(parsed.clients) ? parsed.clients : [],
      capabilities:
        parsed.capabilities && typeof parsed.capabilities === "object" ? parsed.capabilities : {},
      lastDeploy: parsed.lastDeploy,
      deployHistory: Array.isArray(parsed.deployHistory) ? parsed.deployHistory : [],
      lastTest: parsed.lastTest,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
    };
  },
});

export function readMeshWorkspace(): MeshWorkspaceState {
  return meshStore.read();
}

/**
 * 清理已被删除的 SSH 主机在组网工作区中的残留节点与能力缓存，避免出现无法取消勾选的幽灵主机。
 */
export function pruneOrphanedMeshHosts(validHostIds: Set<string>): MeshWorkspaceState {
  const state = readMeshWorkspace();
  const nextNodes = state.nodes.filter((n) => validHostIds.has(n.hostId));
  const nextCapabilities: Record<string, MeshNodeCapability> = {};
  let capChanged = false;
  for (const [hostId, cap] of Object.entries(state.capabilities)) {
    if (validHostIds.has(hostId)) {
      nextCapabilities[hostId] = cap;
    } else {
      capChanged = true;
    }
  }
  if (nextNodes.length === state.nodes.length && !capChanged) {
    return state;
  }
  return writeMeshWorkspace({
    ...state,
    nodes: nextNodes,
    capabilities: nextCapabilities,
    updatedAt: new Date().toISOString(),
  });
}

function writeMeshWorkspace(state: MeshWorkspaceState): MeshWorkspaceState {
  meshStore.write(state);
  return state;
}

/** 根据 Mesh 网段自动分配下一个未占用的隧道 IP（节点从 .1 起，客户端从 .101 起） */
export function allocateNextMeshIp(
  meshCidr: string,
  usedIps: string[],
  startHostOctet: number,
): string {
  const baseIp = stripCidrMask(meshCidr);
  const parts = baseIp.split(".");
  const prefix = parts.length === 4 ? `${parts[0]}.${parts[1]}.${parts[2]}` : "10.10.0";
  const usedSet = new Set(usedIps.map((ip) => stripCidrMask(ip)));

  for (let octet = startHostOctet; octet <= 254; octet += 1) {
    const candidate = `${prefix}.${octet}`;
    if (!usedSet.has(candidate)) {
      return candidate;
    }
  }
  return `${prefix}.${startHostOctet}`;
}

/** 选定一组 SSH 主机加入组网（保留已有节点配置，为新节点自动生成密钥与初始地址） */
export function syncSelectedMeshNodes(hostIds: string[]): MeshWorkspaceState {
  const state = readMeshWorkspace();
  const uniqueIds = [...new Set(hostIds.map((id) => id.trim()).filter(Boolean))];
  const existingMap = new Map(state.nodes.map((n) => [n.hostId, n]));
  const usedIps = [
    ...state.nodes.map((n) => n.wgAddress),
    ...state.clients.map((c) => c.wgAddress),
  ];

  const nextNodes: MeshNodeConfig[] = [];
  for (const hostId of uniqueIds) {
    const existing = existingMap.get(hostId);
    if (existing) {
      nextNodes.push(existing);
      continue;
    }

    const hostRecord = getSshHostRecord(hostId);
    const keyPair = generateWireGuardKeyPair();
    const wgAddress = allocateNextMeshIp(state.global.meshCidr, usedIps, 1);
    usedIps.push(wgAddress);

    const cap = state.capabilities[hostId];
    const rawHostEndpoint = hostRecord
      ? (primarySshEndpoint(hostRecord.endpoints)?.host ?? "")
      : "";
    const parsedHostEp = tryParseMeshEndpoint(rawHostEndpoint);
    nextNodes.push({
      hostId,
      name: hostRecord?.name ?? hostId,
      isHub: false,
      endpoint: parsedHostEp.ok && parsedHostEp.value ? parsedHostEp.value.host : rawHostEndpoint,
      parsedEndpoint: parsedHostEp.ok ? (parsedHostEp.value ?? undefined) : undefined,
      remoteInterface: cap?.detectedInterface ?? "eth0",
      wgAddress,
      lanCidr: cap?.detectedLanCidr ?? "",
      routerGateway: cap?.detectedGateway ?? "",
      staticAddress: cap?.detectedStaticAddress ?? "",
      dnsPrimary: cap?.detectedDns?.[0] ?? "223.5.5.5",
      dnsSecondary: cap?.detectedDns?.[1] ?? "119.29.29.29",
      privateKey: keyPair.privateKey,
      publicKey: keyPair.publicKey,
    });
  }

  // 确保至少有一个 Hub（若当前无 Hub 且有节点，则默认第一个为 Hub）
  if (nextNodes.length > 0 && !nextNodes.some((n) => n.isHub)) {
    nextNodes[0] = { ...nextNodes[0], isHub: true };
  }

  const next: MeshWorkspaceState = {
    ...state,
    version: state.version + 1,
    nodes: nextNodes,
    updatedAt: new Date().toISOString(),
  };
  return writeMeshWorkspace(next);
}

/** 保存全局参数、漫游配置与所有节点配置 */
export function saveMeshGlobalAndNodes(input: {
  global?: Partial<MeshGlobalConfig>;
  roaming?: Partial<MeshRoamingConfig>;
  nodes?: MeshNodeConfig[];
}): MeshWorkspaceState {
  const state = readMeshWorkspace();
  const nextGlobal: MeshGlobalConfig = {
    ...state.global,
    ...input.global,
    interfaceName: (input.global?.interfaceName ?? state.global.interfaceName).trim() || "wg0",
    meshCidr: (input.global?.meshCidr ?? state.global.meshCidr).trim() || "10.10.0.0/24",
    listenPort: Number(input.global?.listenPort ?? state.global.listenPort) || 51820,
    mtu: Number(input.global?.mtu ?? state.global.mtu) || 1380,
    persistentKeepalive: Number(
      input.global?.persistentKeepalive ?? state.global.persistentKeepalive,
    ),
  };

  const rawRoamingEndpoint = (input.roaming?.endpoint ?? state.roaming.endpoint).trim();
  let parsedRoamingEndpoint = state.roaming.parsedEndpoint;
  if (rawRoamingEndpoint) {
    try {
      parsedRoamingEndpoint = parseMeshEndpoint(rawRoamingEndpoint) ?? undefined;
    } catch (err) {
      throw new Error(
        `漫游入口公网地址（Endpoint）格式无效：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  } else {
    parsedRoamingEndpoint = undefined;
  }

  const nextRoaming: MeshRoamingConfig = {
    ...state.roaming,
    ...input.roaming,
    interfaceName:
      (input.roaming?.interfaceName ?? state.roaming.interfaceName).trim() || "wg-roam",
    roamingCidr: (input.roaming?.roamingCidr ?? state.roaming.roamingCidr).trim() || "10.20.0.0/24",
    hubAddress: stripCidrMask(input.roaming?.hubAddress ?? state.roaming.hubAddress) || "10.20.0.1",
    listenPort:
      parsedRoamingEndpoint?.port ??
      (Number(input.roaming?.listenPort ?? state.roaming.listenPort) || 51821),
    endpoint: parsedRoamingEndpoint?.host ?? "",
    parsedEndpoint: parsedRoamingEndpoint,
    mtu: Number(input.roaming?.mtu ?? state.roaming.mtu) || 1380,
    persistentKeepalive: Number(
      input.roaming?.persistentKeepalive ?? state.roaming.persistentKeepalive,
    ),
    defaultDns: (input.roaming?.defaultDns ?? state.roaming.defaultDns).trim(),
  };

  let nextNodes = state.nodes;
  if (Array.isArray(input.nodes)) {
    const existingMap = new Map(state.nodes.map((n) => [n.hostId, n]));
    nextNodes = input.nodes.map((incoming) => {
      const existing = existingMap.get(incoming.hostId);
      const keys =
        incoming.privateKey && incoming.publicKey
          ? { privateKey: incoming.privateKey, publicKey: incoming.publicKey }
          : existing
            ? { privateKey: existing.privateKey, publicKey: existing.publicKey }
            : generateWireGuardKeyPair();

      const rawNodeEndpoint = (incoming.endpoint ?? "").trim();
      let parsedNodeEndpoint: MeshNodeConfig["parsedEndpoint"];
      if (rawNodeEndpoint) {
        try {
          parsedNodeEndpoint = parseMeshEndpoint(rawNodeEndpoint) ?? undefined;
        } catch (err) {
          throw new Error(
            `节点「${incoming.name || incoming.hostId}」的公网接入地址（Endpoint）格式无效：${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      }

      return {
        ...incoming,
        endpoint: parsedNodeEndpoint?.host ?? "",
        parsedEndpoint: parsedNodeEndpoint,
        listenPort: parsedNodeEndpoint?.port ?? incoming.listenPort,
        privateKey: keys.privateKey,
        publicKey: keys.publicKey,
      };
    });

    // 确保只有一个漫游 Hub
    const hubIndex = nextNodes.findIndex((n) => n.isHub);
    if (nextNodes.length > 0) {
      const activeHubIdx = hubIndex >= 0 ? hubIndex : 0;
      nextNodes = nextNodes.map((n, idx) => ({ ...n, isHub: idx === activeHubIdx }));
    }
  }

  // 已存在启用的直连客户端时，禁止通过保存全局/节点配置把节点 Endpoint 清空
  if (state.clients.some((c) => c.enabled && getClientLinkMode(c) === "direct")) {
    assertDirectClientsConfigurable({
      global: nextGlobal,
      roaming: nextRoaming,
      nodes: nextNodes,
    });
  }

  const next: MeshWorkspaceState = {
    ...state,
    version: state.version + 1,
    global: nextGlobal,
    roaming: nextRoaming,
    nodes: nextNodes,
    updatedAt: new Date().toISOString(),
  };
  return writeMeshWorkspace(next);
}

/** 轮换指定节点的 WireGuard 密钥对 */
export function rotateMeshNodeKeys(hostId: string): MeshWorkspaceState {
  const state = readMeshWorkspace();
  const target = state.nodes.find((n) => n.hostId === hostId);
  if (!target) {
    throw new Error("未找到指定的组网节点。");
  }
  const keyPair = generateWireGuardKeyPair();
  const next: MeshWorkspaceState = {
    ...state,
    version: state.version + 1,
    nodes: state.nodes.map((n) =>
      n.hostId === hostId
        ? { ...n, privateKey: keyPair.privateKey, publicKey: keyPair.publicKey }
        : n,
    ),
    updatedAt: new Date().toISOString(),
  };
  return writeMeshWorkspace(next);
}

/** 创建或更新漫游客户端 */
export function upsertMeshClient(input: {
  id?: string;
  name: string;
  enabled?: boolean;
  wgAddress?: string;
  dns?: string;
  routeMode?: MeshClientRouteMode;
  linkMode?: MeshClientLinkMode;
  customAllowedIps?: string;
  usePresharedKey?: boolean;
  rotateKeys?: boolean;
}): { state: MeshWorkspaceState; client: MeshClientConfig } {
  const state = readMeshWorkspace();
  const name = input.name.trim();
  if (!name) {
    throw new Error("请输入漫游客户端名称。");
  }

  const now = new Date().toISOString();
  const existing = input.id ? state.clients.find((c) => c.id === input.id) : undefined;
  const dedicatedRoaming = usesDedicatedRoamingInterface(state.global, state.roaming);
  const usedIps = [
    ...state.nodes.map((n) => n.wgAddress),
    state.roaming.hubAddress,
    ...state.clients.filter((c) => c.id !== existing?.id).map((c) => c.wgAddress),
  ];

  const wgAddress =
    input.wgAddress?.trim() ||
    existing?.wgAddress ||
    allocateNextMeshIp(
      dedicatedRoaming ? state.roaming.roamingCidr : state.global.meshCidr,
      usedIps,
      dedicatedRoaming ? 2 : 101,
    );
  const normalizedWgAddress = stripCidrMask(wgAddress);
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(normalizedWgAddress)) {
    throw new Error("隧道 IP 格式无效，请填写 IPv4 地址。");
  }
  if (usedIps.some((ip) => stripCidrMask(ip) === normalizedWgAddress)) {
    throw new Error(`隧道 IP ${normalizedWgAddress} 已被其他节点或客户端占用，请更换。`);
  }

  const linkMode: MeshClientLinkMode = input.linkMode ?? existing?.linkMode ?? "relay";
  if (linkMode === "direct") {
    // 直连模式要求每个节点都有公网可达 Endpoint，缺失时拒绝保存并列出节点名
    assertDirectClientsConfigurable(state);
  }

  const keyPair =
    !existing || input.rotateKeys
      ? generateWireGuardKeyPair()
      : { privateKey: existing.privateKey, publicKey: existing.publicKey };

  const presharedKey =
    input.usePresharedKey === false
      ? undefined
      : input.usePresharedKey === true
        ? existing?.presharedKey && !input.rotateKeys
          ? existing.presharedKey
          : generateWireGuardPresharedKey()
        : existing?.presharedKey;

  const client: MeshClientConfig = {
    id: existing?.id ?? randomUUID(),
    name,
    enabled: input.enabled ?? existing?.enabled ?? true,
    wgAddress: normalizedWgAddress,
    dns: input.dns?.trim() ?? existing?.dns ?? "223.5.5.5",
    routeMode: input.routeMode ?? existing?.routeMode ?? "lan",
    linkMode,
    customAllowedIps:
      input.customAllowedIps !== undefined
        ? input.customAllowedIps.trim() || undefined
        : existing?.customAllowedIps,
    privateKey: keyPair.privateKey,
    publicKey: keyPair.publicKey,
    presharedKey,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };

  const nextClients = existing
    ? state.clients.map((c) => (c.id === existing.id ? client : c))
    : [...state.clients, client];

  const next = writeMeshWorkspace({
    ...state,
    version: state.version + 1,
    clients: nextClients,
    updatedAt: now,
  });

  return { state: next, client };
}

export function deleteMeshClient(clientId: string): MeshWorkspaceState {
  const state = readMeshWorkspace();
  const next = writeMeshWorkspace({
    ...state,
    version: state.version + 1,
    clients: state.clients.filter((c) => c.id !== clientId),
    updatedAt: new Date().toISOString(),
  });
  return next;
}

export function saveMeshCapabilities(
  results: Record<string, MeshNodeCapability>,
): MeshWorkspaceState {
  const state = readMeshWorkspace();
  // 若节点某些网络字段为空且刚刚探测出了值，自动辅助填充
  const nextNodes = state.nodes.map((node) => {
    const cap = results[node.hostId];
    if (!cap || !cap.ok) return node;
    return {
      ...node,
      remoteInterface:
        !node.remoteInterface || node.remoteInterface === "eth0"
          ? (cap.detectedInterface ?? node.remoteInterface)
          : node.remoteInterface,
      staticAddress: node.staticAddress || cap.detectedStaticAddress || "",
      routerGateway: node.routerGateway || cap.detectedGateway || "",
      lanCidr: node.lanCidr || cap.detectedLanCidr || "",
      dnsPrimary: node.dnsPrimary || cap.detectedDns?.[0] || "223.5.5.5",
      dnsSecondary: node.dnsSecondary || cap.detectedDns?.[1] || "119.29.29.29",
    };
  });

  return writeMeshWorkspace({
    ...state,
    nodes: nextNodes,
    capabilities: { ...state.capabilities, ...results },
    updatedAt: new Date().toISOString(),
  });
}

export function saveMeshDeployResults(
  results: MeshNodeDeployResult[],
  files: ConfigFileSnapshot[] = [],
): MeshWorkspaceState {
  const state = readMeshWorkspace();
  const deployedAt = new Date().toISOString();
  const overallOk = results.length > 0 && results.every((r) => r.ok);
  const okCount = results.filter((r) => r.ok).length;
  const entry = createDeployHistoryEntry({
    module: "mesh",
    deployedAt,
    overallOk,
    summary: overallOk
      ? `成功下发 WireGuard 配置至 ${okCount}/${results.length} 台节点`
      : `部分失败：成功 ${okCount}/${results.length} 台组网节点`,
    nodeResults: results.map((r) => ({
      hostId: r.hostId,
      hostName: r.nodeName,
      ok: r.ok,
      stdout: r.log,
      error: r.error,
    })),
    files,
  });

  return writeMeshWorkspace({
    ...state,
    lastDeploy: {
      deployedAt,
      overallOk,
      results,
    },
    deployHistory: appendDeployHistory(state.deployHistory, entry),
    updatedAt: deployedAt,
  });
}

export function saveMeshConnectivityReport(report: MeshConnectivityReport): MeshWorkspaceState {
  const state = readMeshWorkspace();
  return writeMeshWorkspace({
    ...state,
    lastTest: report,
    updatedAt: new Date().toISOString(),
  });
}
