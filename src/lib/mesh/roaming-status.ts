import { getClientLinkMode } from "./client-link";
import type {
  MeshClientConfig,
  MeshNodeConfig,
  MeshNodeRuntimePeer,
  MeshNodeRuntimeStatus,
  MeshPingCheckItem,
  MeshRoamingClientStatus,
  MeshRoamingNodeLatency,
} from "./types";

function stripMask(ipOrCidr: string): string {
  return ipOrCidr.trim().split("/")[0] ?? ipOrCidr.trim();
}

const HANDSHAKE_ONLINE_SEC = 300;

function isPeerOnline(peer: MeshNodeRuntimePeer | undefined): boolean {
  return Boolean(
    peer?.latestHandshakeSec !== undefined && peer.latestHandshakeSec < HANDSHAKE_ONLINE_SEC,
  );
}

/**
 * 汇总已启用漫游客户端的运行态与各节点延迟：
 * - relay 客户端：握手 / 流量 / 对端地址只从 Hub 运行态读取（独立漫游接口或复用接口）
 * - direct 客户端：从所有节点 wg0 的运行态按公钥聚合（任一节点握手活跃即在线，流量跨节点求和，
 *   对端地址取最近握手节点），并把每节点链路运行态写入 nodeLatencies
 */
export function summarizeRoamingClients(
  nodes: MeshNodeConfig[],
  enabledClients: MeshClientConfig[],
  nodeRuntimes: MeshNodeRuntimeStatus[],
  dedicatedRoaming: boolean,
  pings: MeshPingCheckItem[],
): MeshRoamingClientStatus[] {
  const runtimeByHost = new Map(nodeRuntimes.map((runtime) => [runtime.hostId, runtime]));
  const hubNode = nodes.find((n) => n.isHub) ?? nodes[0];
  const hubRuntime = hubNode ? runtimeByHost.get(hubNode.hostId) : undefined;
  const hubPeers = dedicatedRoaming
    ? (hubRuntime?.roamingInterface?.peers ?? [])
    : (hubRuntime?.peers ?? []);
  const hubPeerByPubKey = new Map(hubPeers.map((peer) => [peer.publicKey, peer]));
  const sortedNodes = [...nodes].sort((a, b) => Number(b.isHub) - Number(a.isHub));

  return enabledClients.map((client) => {
    const linkMode = getClientLinkMode(client);
    const toClientId = `client-${client.id}`;

    const hubPeer = hubPeerByPubKey.get(client.publicKey);
    const nodePeerByHost = new Map<string, MeshNodeRuntimePeer>();
    if (linkMode === "direct") {
      for (const runtime of nodeRuntimes) {
        const peer = runtime.peers.find((p) => p.publicKey === client.publicKey);
        if (peer) nodePeerByHost.set(runtime.hostId, peer);
      }
    }

    const nodeLatencies: MeshRoamingNodeLatency[] = sortedNodes.map((node) => {
      const ping = pings.find(
        (p) =>
          p.targetType === "roaming" && p.fromHostId === node.hostId && p.toHostId === toClientId,
      );
      const perNodePeer = linkMode === "direct" ? nodePeerByHost.get(node.hostId) : undefined;
      return {
        fromHostId: node.hostId,
        fromName: node.name,
        isHub: node.isHub,
        ok: Boolean(ping?.ok),
        latencyMs: ping?.latencyMs,
        packetLoss: ping?.packetLoss,
        error: ping?.error,
        ...(perNodePeer
          ? {
              endpoint: perNodePeer.endpoint,
              latestHandshakeSec: perNodePeer.latestHandshakeSec,
              handshakeOnline: isPeerOnline(perNodePeer),
              rxBytes: perNodePeer.rxBytes,
              txBytes: perNodePeer.txBytes,
            }
          : {}),
      };
    });

    let endpoint: string | undefined;
    let latestHandshakeSec: number | undefined;
    let rxBytes = 0;
    let txBytes = 0;
    let handshakeOnline = false;

    if (linkMode === "direct") {
      const directPeers = [...nodePeerByHost.values()];
      let latestPeer: MeshNodeRuntimePeer | undefined;
      for (const peer of directPeers) {
        if (peer.latestHandshakeSec === undefined) continue;
        if (
          latestPeer?.latestHandshakeSec === undefined ||
          peer.latestHandshakeSec < latestPeer.latestHandshakeSec
        ) {
          latestPeer = peer;
        }
      }
      latestHandshakeSec = latestPeer?.latestHandshakeSec;
      endpoint = latestPeer?.endpoint ?? directPeers.find((p) => p.endpoint)?.endpoint;
      handshakeOnline = directPeers.some(isPeerOnline);
      rxBytes = directPeers.reduce((sum, p) => sum + p.rxBytes, 0);
      txBytes = directPeers.reduce((sum, p) => sum + p.txBytes, 0);
    } else {
      endpoint = hubPeer?.endpoint;
      latestHandshakeSec = hubPeer?.latestHandshakeSec;
      handshakeOnline = isPeerOnline(hubPeer);
      rxBytes = hubPeer?.rxBytes ?? 0;
      txBytes = hubPeer?.txBytes ?? 0;
    }

    return {
      clientId: client.id,
      name: client.name,
      wgAddress: stripMask(client.wgAddress),
      routeMode: client.routeMode,
      linkMode,
      endpoint,
      latestHandshakeSec,
      rxBytes,
      txBytes,
      handshakeOnline,
      reachable: nodeLatencies.some((n) => n.ok),
      nodeLatencies,
    };
  });
}
