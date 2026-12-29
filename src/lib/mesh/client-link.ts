import type {
  MeshClientConfig,
  MeshClientLinkMode,
  MeshGlobalConfig,
  MeshRoamingConfig,
} from "./types";

/** 读取客户端组网方式：缺省或非法值一律视为 relay（仅经 Hub 转发） */
export function getClientLinkMode(
  client: Pick<MeshClientConfig, "linkMode"> | undefined,
): MeshClientLinkMode {
  return client?.linkMode === "direct" ? "direct" : "relay";
}

/** 按启用状态与组网方式拆分客户端，供配置生成、运行态汇总与拓扑模型共用 */
export function partitionEnabledClients(clients: MeshClientConfig[]): {
  enabled: MeshClientConfig[];
  relay: MeshClientConfig[];
  direct: MeshClientConfig[];
} {
  const enabled = clients.filter((c) => c.enabled);
  const relay = enabled.filter((c) => getClientLinkMode(c) === "relay");
  const direct = enabled.filter((c) => getClientLinkMode(c) === "direct");
  return { enabled, relay, direct };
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
