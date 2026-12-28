import { randomUUID } from "node:crypto";

import { getSshHostRecord } from "../ssh/store";
import { createJsonStore, type JsonStore } from "../storage/json-store";
import {
  fArray,
  fBoolean,
  fEnum,
  fNumber,
  fOptional,
  fRecord,
  fSane,
  fString,
  looseObject,
  object,
  withFallback,
  type Field,
} from "../storage/schema";
import { stripCidrMask, usesDedicatedRoamingInterface } from "./config-builder";
import { generateWireGuardKeyPair, generateWireGuardPresharedKey } from "./crypto";
import type {
  MeshClientConfig,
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

const globalConfigField: Field<MeshGlobalConfig> = looseObject({
  interfaceName: withFallback(fOptional(fString({ nonEmpty: true })), () => "wg0"),
  meshCidr: withFallback(fOptional(fString({ nonEmpty: true })), () => "10.10.0.0/24"),
  listenPort: withFallback(fOptional(fNumber({ int: true, min: 1, max: 65535 })), () => 51820),
  mtu: withFallback(fOptional(fNumber({ int: true, min: 576, max: 9000 })), () => 1380),
  persistentKeepalive: withFallback(fOptional(fNumber({ int: true, min: 0 })), () => 25),
  preserveSourceIp: withFallback(fOptional(fBoolean()), () => true),
  mssClamping: withFallback(fOptional(fBoolean()), () => true),
});

const roamingConfigField: Field<MeshRoamingConfig> = looseObject({
  enabled: withFallback(fOptional(fBoolean()), () => true),
  interfaceName: withFallback(fOptional(fString({ nonEmpty: true })), () => "wg-roam"),
  roamingCidr: withFallback(fOptional(fString({ nonEmpty: true })), () => "10.20.0.0/24"),
  hubAddress: withFallback(fOptional(fString({ nonEmpty: true })), () => "10.20.0.1"),
  listenPort: withFallback(fOptional(fNumber({ int: true, min: 1, max: 65535 })), () => 51821),
  endpoint: withFallback(fOptional(fString()), () => ""),
  mtu: withFallback(fOptional(fNumber({ int: true, min: 576, max: 9000 })), () => 1380),
  persistentKeepalive: withFallback(fOptional(fNumber({ int: true, min: 0 })), () => 25),
  defaultDns: withFallback(fOptional(fString()), () => "223.5.5.5"),
});

const nodeConfigField: Field<MeshNodeConfig> = looseObject({
  hostId: fString({ nonEmpty: true }),
  name: withFallback(fOptional(fString()), () => ""),
  isHub: withFallback(fOptional(fBoolean()), () => false),
  endpoint: withFallback(fOptional(fString()), () => ""),
  listenPort: fOptional(fNumber({ int: true, min: 1, max: 65535 })),
  remoteInterface: withFallback(fOptional(fString()), () => "eth0"),
  wgAddress: fString(),
  lanCidr: withFallback(fOptional(fString()), () => ""),
  routerGateway: withFallback(fOptional(fString()), () => ""),
  staticAddress: withFallback(fOptional(fString()), () => ""),
  dnsPrimary: withFallback(fOptional(fString()), () => "223.5.5.5"),
  dnsSecondary: withFallback(fOptional(fString()), () => "119.29.29.29"),
  privateKey: fString({ nonEmpty: true }),
  publicKey: fString({ nonEmpty: true }),
});

const clientConfigField: Field<MeshClientConfig> = looseObject({
  id: fString({ nonEmpty: true }),
  name: fString(),
  enabled: withFallback(fOptional(fBoolean()), () => true),
  wgAddress: fString(),
  dns: withFallback(fOptional(fString()), () => "223.5.5.5"),
  routeMode: withFallback(fOptional(fEnum(["lan", "all"] as const)), () => "lan" as const),
  customAllowedIps: fOptional(fString()),
  privateKey: fString({ nonEmpty: true }),
  publicKey: fString({ nonEmpty: true }),
  presharedKey: fOptional(fString()),
  createdAt: fString(),
  updatedAt: fString(),
});

const capabilityField: Field<MeshNodeCapability> = looseObject({
  hostId: fString(),
  ok: fBoolean(),
  checkedAt: fString(),
  sshReachable: withFallback(fOptional(fBoolean()), () => false),
  canElevate: withFallback(fOptional(fBoolean()), () => false),
  wgInstalled: withFallback(fOptional(fBoolean()), () => false),
  wgVersion: fOptional(fString()),
  wgQuickInstalled: withFallback(fOptional(fBoolean()), () => false),
  kernelModuleReady: withFallback(fOptional(fBoolean()), () => false),
  ipForwardEnabled: withFallback(fOptional(fBoolean()), () => false),
  currentWgActive: withFallback(fOptional(fBoolean()), () => false),
  detectedInterface: fOptional(fString()),
  detectedStaticAddress: fOptional(fString()),
  detectedGateway: fOptional(fString()),
  detectedLanCidr: fOptional(fString()),
  detectedDns: fSane(fArray(fString())),
  message: withFallback(fOptional(fString()), () => ""),
  error: fOptional(fString()),
});

const deployResultField: Field<MeshNodeDeployResult> = looseObject({
  hostId: fString(),
  nodeName: fString(),
  ok: fBoolean(),
  deployedAt: fString(),
  log: withFallback(fOptional(fString()), () => ""),
  error: fOptional(fString()),
});

const pingCheckField: Field<MeshConnectivityReport["pings"][number]> = looseObject({
  fromHostId: fString(),
  fromName: fString(),
  toHostId: fString(),
  toName: fString(),
  targetType: withFallback(fOptional(fEnum(["tunnel", "lan"] as const)), () => "tunnel" as const),
  targetIp: fString(),
  ok: fBoolean(),
  latencyMs: fOptional(fNumber({ min: 0 })),
  packetLoss: fOptional(fString()),
  error: fOptional(fString()),
});

const runtimePeerField: Field<MeshConnectivityReport["nodes"][number]["peers"][number]> =
  looseObject({
    publicKey: fString(),
    label: fOptional(fString()),
    endpoint: fOptional(fString()),
    latestHandshakeSec: fOptional(fNumber({ min: 0 })),
    rxBytes: withFallback(fOptional(fNumber({ min: 0 })), () => 0),
    txBytes: withFallback(fOptional(fNumber({ min: 0 })), () => 0),
  });

const runtimeStatusField: Field<MeshConnectivityReport["nodes"][number]> = looseObject({
  hostId: fString(),
  nodeName: fString(),
  interfaceName: fString(),
  active: withFallback(fOptional(fBoolean()), () => false),
  listenPort: fOptional(fNumber({ int: true, min: 1, max: 65535 })),
  peers: withFallback(fOptional(fArray(runtimePeerField)), () => []),
  error: fOptional(fString()),
});

const connectivityReportField: Field<MeshConnectivityReport> = looseObject({
  testedAt: fString(),
  overallOk: fBoolean(),
  pings: withFallback(fOptional(fArray(pingCheckField)), () => []),
  nodes: withFallback(fOptional(fArray(runtimeStatusField)), () => []),
});

const workspaceField: Field<MeshWorkspaceState> = object({
  version: withFallback(fOptional(fNumber({ int: true, min: 1 })), () => 1),
  global: withFallback(fOptional(globalConfigField), () => ({ ...DEFAULT_GLOBAL_CONFIG })),
  roaming: withFallback(fOptional(roamingConfigField), () => ({ ...DEFAULT_ROAMING_CONFIG })),
  nodes: withFallback(fOptional(fArray(nodeConfigField)), () => []),
  clients: withFallback(fOptional(fArray(clientConfigField)), () => []),
  capabilities: withFallback(fOptional(fRecord(capabilityField)), () => ({})),
  lastDeploy: fOptional(
    object({
      deployedAt: fString(),
      overallOk: fBoolean(),
      results: fArray(deployResultField),
    }),
  ),
  lastTest: fOptional(connectivityReportField),
  updatedAt: fString(),
});

const meshStore: JsonStore<MeshWorkspaceState> = createJsonStore(
  "wireguard-mesh.json",
  workspaceField,
);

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

export function readMeshWorkspace(): MeshWorkspaceState {
  return meshStore.read() ?? createDefaultWorkspace();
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
export function syncSelectedMeshNodes(hostIds: string[]): Promise<MeshWorkspaceState> {
  const uniqueIds = [...new Set(hostIds.map((id) => id.trim()).filter(Boolean))];
  return meshStore.mutate((current) => {
    const state = current ?? createDefaultWorkspace();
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
      nextNodes.push({
        hostId,
        name: hostRecord?.name ?? hostId,
        isHub: false,
        endpoint: hostRecord?.host ?? "",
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

    return {
      ...state,
      version: state.version + 1,
      nodes: nextNodes,
      updatedAt: new Date().toISOString(),
    };
  });
}

/** 保存全局参数、漫游配置与所有节点配置 */
export function saveMeshGlobalAndNodes(input: {
  global?: Partial<MeshGlobalConfig>;
  roaming?: Partial<MeshRoamingConfig>;
  nodes?: MeshNodeConfig[];
}): Promise<MeshWorkspaceState> {
  return meshStore.mutate((current) => {
    const state = current ?? createDefaultWorkspace();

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

    const nextRoaming: MeshRoamingConfig = {
      ...state.roaming,
      ...input.roaming,
      interfaceName:
        (input.roaming?.interfaceName ?? state.roaming.interfaceName).trim() || "wg-roam",
      roamingCidr:
        (input.roaming?.roamingCidr ?? state.roaming.roamingCidr).trim() || "10.20.0.0/24",
      hubAddress:
        stripCidrMask(input.roaming?.hubAddress ?? state.roaming.hubAddress) || "10.20.0.1",
      listenPort: Number(input.roaming?.listenPort ?? state.roaming.listenPort) || 51821,
      endpoint: (input.roaming?.endpoint ?? state.roaming.endpoint).trim(),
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
        return {
          ...incoming,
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

    return {
      ...state,
      version: state.version + 1,
      global: nextGlobal,
      roaming: nextRoaming,
      nodes: nextNodes,
      updatedAt: new Date().toISOString(),
    };
  });
}

/** 轮换指定节点的 WireGuard 密钥对 */
export function rotateMeshNodeKeys(hostId: string): Promise<MeshWorkspaceState> {
  return meshStore.mutate((current) => {
    const state = current ?? createDefaultWorkspace();
    const target = state.nodes.find((n) => n.hostId === hostId);
    if (!target) {
      throw new Error("未找到指定的组网节点。");
    }
    const keyPair = generateWireGuardKeyPair();
    return {
      ...state,
      version: state.version + 1,
      nodes: state.nodes.map((n) =>
        n.hostId === hostId
          ? { ...n, privateKey: keyPair.privateKey, publicKey: keyPair.publicKey }
          : n,
      ),
      updatedAt: new Date().toISOString(),
    };
  });
}

/** 创建或更新漫游客户端 */
export async function upsertMeshClient(input: {
  id?: string;
  name: string;
  enabled?: boolean;
  wgAddress?: string;
  dns?: string;
  routeMode?: MeshClientRouteMode;
  customAllowedIps?: string;
  usePresharedKey?: boolean;
  rotateKeys?: boolean;
}): Promise<{ state: MeshWorkspaceState; client: MeshClientConfig }> {
  const name = input.name.trim();
  if (!name) {
    throw new Error("请输入漫游客户端名称。");
  }

  const now = new Date().toISOString();
  let createdClient: MeshClientConfig | null = null;
  const nextState = await meshStore.mutate((current) => {
    const state = current ?? createDefaultWorkspace();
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
      wgAddress: stripCidrMask(wgAddress),
      dns: input.dns?.trim() ?? existing?.dns ?? "223.5.5.5",
      routeMode: input.routeMode ?? existing?.routeMode ?? "lan",
      customAllowedIps: input.customAllowedIps?.trim() || undefined,
      privateKey: keyPair.privateKey,
      publicKey: keyPair.publicKey,
      presharedKey,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    const nextClients = existing
      ? state.clients.map((c) => (c.id === existing.id ? client : c))
      : [...state.clients, client];

    createdClient = client;
    return {
      ...state,
      version: state.version + 1,
      clients: nextClients,
      updatedAt: now,
    };
  });

  return { state: nextState, client: createdClient! };
}

export function deleteMeshClient(clientId: string): Promise<MeshWorkspaceState> {
  return meshStore.mutate((current) => {
    const state = current ?? createDefaultWorkspace();
    return {
      ...state,
      version: state.version + 1,
      clients: state.clients.filter((c) => c.id !== clientId),
      updatedAt: new Date().toISOString(),
    };
  });
}

export function saveMeshCapabilities(
  results: Record<string, MeshNodeCapability>,
): Promise<MeshWorkspaceState> {
  return meshStore.mutate((current) => {
    const state = current ?? createDefaultWorkspace();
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

    return {
      ...state,
      nodes: nextNodes,
      capabilities: { ...state.capabilities, ...results },
      updatedAt: new Date().toISOString(),
    };
  });
}

export function saveMeshDeployResults(
  results: MeshNodeDeployResult[],
): Promise<MeshWorkspaceState> {
  return meshStore.mutate((current) => {
    const state = current ?? createDefaultWorkspace();
    return {
      ...state,
      lastDeploy: {
        deployedAt: new Date().toISOString(),
        overallOk: results.length > 0 && results.every((r) => r.ok),
        results,
      },
      updatedAt: new Date().toISOString(),
    };
  });
}

export function saveMeshConnectivityReport(
  report: MeshConnectivityReport,
): Promise<MeshWorkspaceState> {
  return meshStore.mutate((current) => {
    const state = current ?? createDefaultWorkspace();
    return {
      ...state,
      lastTest: report,
      updatedAt: new Date().toISOString(),
    };
  });
}
