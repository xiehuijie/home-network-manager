import dagre from "@dagrejs/dagre";

import type { TopologyModel, TopologyNode } from "./topology-model";

export const SITE_NODE_SIZE = { width: 208, height: 68 } as const;
export const CLIENT_NODE_SIZE = { width: 176, height: 60 } as const;
const NODE_SEP = 20;
const RANK_SEP = 120;

export type NodeSize = { width: number; height: number };

export function topologyNodeSize(kind: "site" | "client"): NodeSize {
  return kind === "site" ? SITE_NODE_SIZE : CLIENT_NODE_SIZE;
}

export type TopologyLayout = {
  /** 节点左上角坐标（xyflow position） */
  positions: Record<string, { x: number; y: number }>;
  /** 站点全互联边使用的上下锚点方向 */
  siteEdgeHandles: Record<string, { sourceHandle: string; targetHandle: string }>;
};

/**
 * 基于 dagre 的分层布局：
 * - 层级边：Hub → 非 Hub 站点（合成）、Hub → relay 客户端、各节点 → direct 客户端
 * - 站点两两全互联边不参与布局，避免同层环边破坏分层
 */
export function layoutTopology(model: TopologyModel): TopologyLayout {
  const g = new dagre.graphlib.Graph();
  g.setDefaultEdgeLabel(() => ({}));
  g.setGraph({
    rankdir: "LR",
    nodesep: NODE_SEP,
    ranksep: RANK_SEP,
    marginx: 16,
    marginy: 16,
  });

  for (const node of model.nodes) {
    const size = topologyNodeSize(node.kind);
    g.setNode(node.id, { width: size.width, height: size.height });
  }

  const addEdge = (from: string, to: string) => {
    if (from === to) return;
    if (!g.hasNode(from) || !g.hasNode(to)) return;
    if (g.hasEdge(from, to)) return;
    g.setEdge(from, to);
  };

  const siteNodes = model.nodes.filter(
    (node): node is Extract<TopologyNode, { kind: "site" }> => node.kind === "site",
  );
  const hub = siteNodes.find((node) => node.data.isHub) ?? siteNodes[0];
  for (const site of siteNodes) {
    if (hub && site.id !== hub.id) addEdge(hub.id, site.id);
  }
  for (const edge of model.edges) {
    if (edge.kind === "site-link") continue;
    addEdge(edge.source, edge.target);
  }

  dagre.layout(g);

  const positions: Record<string, { x: number; y: number }> = {};
  for (const node of model.nodes) {
    const laid = g.node(node.id) as { x?: number; y?: number } | undefined;
    const size = topologyNodeSize(node.kind);
    positions[node.id] = {
      x: Math.round((laid?.x ?? 0) - size.width / 2),
      y: Math.round((laid?.y ?? 0) - size.height / 2),
    };
  }

  const siteEdgeHandles: Record<string, { sourceHandle: string; targetHandle: string }> = {};
  for (const edge of model.edges) {
    if (edge.kind !== "site-link") continue;
    const sourceY = positions[edge.source]?.y ?? 0;
    const targetY = positions[edge.target]?.y ?? 0;
    siteEdgeHandles[edge.id] =
      sourceY <= targetY
        ? { sourceHandle: "site-bottom-out", targetHandle: "site-top-in" }
        : { sourceHandle: "site-top-out", targetHandle: "site-bottom-in" };
  }

  return { positions, siteEdgeHandles };
}
