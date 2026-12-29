import type { Edge, Node } from "@xyflow/react";

import type {
  TopologyClientNodeData,
  TopologyEdge,
  TopologySiteNodeData,
  TopologyStatus,
} from "@/lib/mesh/topology-model";

export const EDGE_STATUS_COLORS: Record<TopologyStatus, string> = {
  testing: "#38bdf8",
  ok: "#10b981",
  degraded: "#f59e0b",
  error: "#f43f5e",
  idle: "#94a3b8",
};

export const EDGE_STATUS_PILL_CLASS: Record<TopologyStatus, string> = {
  testing: "border-sky-400/50 bg-sky-50/95 text-sky-700 dark:bg-sky-950/90 dark:text-sky-200",
  ok: "border-emerald-500/40 bg-emerald-50/95 text-emerald-800 dark:bg-emerald-950/90 dark:text-emerald-200",
  degraded:
    "border-amber-500/50 bg-amber-50/95 text-amber-800 dark:bg-amber-950/90 dark:text-amber-200",
  error: "border-rose-500/50 bg-rose-50/95 text-rose-700 dark:bg-rose-950/90 dark:text-rose-200",
  idle: "border-slate-300/70 bg-white/90 text-slate-600 dark:border-white/15 dark:bg-slate-900/90 dark:text-slate-300",
};

export const EDGE_STATUS_LABEL: Record<TopologyStatus, string> = {
  testing: "测速中",
  ok: "正常",
  degraded: "降级",
  error: "异常",
  idle: "未测试",
};

export const EDGE_KIND_LABEL: Record<TopologyEdge["kind"], string> = {
  "site-link": "站点互联",
  "relay-link": "经 Hub 转发",
  "direct-link": "直连各节点",
};

export type TopologyFlowNodeData = {
  nodeKind: "site" | "client";
  site?: TopologySiteNodeData;
  client?: TopologyClientNodeData;
  focused: boolean;
  dimmed: boolean;
  matched: boolean;
};

export type TopologyFlowNode = Node<TopologyFlowNodeData, "siteNode" | "roamingNode">;

export type TopologyFlowEdgeData = {
  edge: TopologyEdge;
  highlighted: boolean;
  selected: boolean;
  dimmed: boolean;
};

export type TopologyFlowEdge = Edge<TopologyFlowEdgeData, "flowEdge">;
