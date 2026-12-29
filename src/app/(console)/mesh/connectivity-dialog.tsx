"use client";

import { GlassButton } from "@home-network/liquid-glass";
import { useCallback, useMemo, useState } from "react";

import { formatBytesShort } from "@/lib/format";
import { layoutTopology } from "@/lib/mesh/topology-layout";
import {
  buildTopologyModel,
  findFocusPath,
  formatHandshake,
  listEnabledClientStatuses,
  type TopologyViewMode,
} from "@/lib/mesh/topology-model";
import type { MeshClientConfig, MeshConnectivityReport, MeshNodeConfig } from "@/lib/mesh/types";

import { DraggableGlassDialog } from "../components/draggable-glass-dialog";
import { TopologyCanvas } from "./topology/topology-canvas";
import { TopologyDetailPanel } from "./topology/topology-detail-panel";
import { TopologyToolbar } from "./topology/topology-toolbar";
import type {
  TopologyFlowEdge,
  TopologyFlowEdgeData,
  TopologyFlowNode,
  TopologyFlowNodeData,
} from "./topology/types";

export type MeshConnectivityDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  nodes: MeshNodeConfig[];
  clients: MeshClientConfig[];
  interfaceName: string;
  report: MeshConnectivityReport | null;
  dedicatedRoaming: boolean;
  testing: boolean;
  onRetest: () => void;
};

export function MeshConnectivityDialog({
  open,
  onOpenChange,
  nodes,
  clients,
  interfaceName,
  report,
  dedicatedRoaming,
  testing,
  onRetest,
}: MeshConnectivityDialogProps) {
  const [showRoamingDetails, setShowRoamingDetails] = useState(false);
  const [showPingDetails, setShowPingDetails] = useState(false);
  const [viewMode, setViewMode] = useState<TopologyViewMode>("all");
  const [onlyOnlineRoaming, setOnlyOnlineRoaming] = useState(false);
  const [showSiteLinks, setShowSiteLinks] = useState(true);
  const [search, setSearch] = useState("");
  const [focusedNodeId, setFocusedNodeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);

  const model = useMemo(
    () =>
      buildTopologyModel({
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
      }),
    [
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
    ],
  );

  const layout = useMemo(() => layoutTopology(model), [model]);

  const activeFocusId =
    focusedNodeId && model.nodes.some((n) => n.id === focusedNodeId) ? focusedNodeId : null;
  const spotlight = useMemo(() => findFocusPath(model, activeFocusId), [model, activeFocusId]);
  const focusedNode = useMemo(
    () => (activeFocusId ? (model.nodes.find((n) => n.id === activeFocusId) ?? null) : null),
    [model, activeFocusId],
  );
  const selectedEdge = useMemo(
    () => (selectedEdgeId ? (model.edges.find((e) => e.id === selectedEdgeId) ?? null) : null),
    [model, selectedEdgeId],
  );

  const roamingClients = useMemo(
    () => listEnabledClientStatuses({ nodes, clients, report, dedicatedRoaming }),
    [nodes, clients, report, dedicatedRoaming],
  );

  const flowNodes = useMemo<TopologyFlowNode[]>(
    () =>
      model.nodes.map((node) => {
        const data: TopologyFlowNodeData = {
          nodeKind: node.kind,
          site: node.kind === "site" ? node.data : undefined,
          client: node.kind === "client" ? node.data : undefined,
          focused: node.id === activeFocusId,
          dimmed: spotlight ? !spotlight.nodes.has(node.id) : false,
          matched: node.matched,
        };
        return {
          id: node.id,
          type: node.kind === "site" ? "siteNode" : "roamingNode",
          position: layout.positions[node.id] ?? { x: 0, y: 0 },
          data,
        };
      }),
    [model, layout, activeFocusId, spotlight],
  );

  const flowEdges = useMemo<TopologyFlowEdge[]>(
    () =>
      model.edges.map((edge) => {
        const highlighted = spotlight ? spotlight.edges.has(edge.id) : false;
        const selected = edge.id === selectedEdgeId;
        const dimmed = spotlight ? !highlighted : false;
        const handles = layout.siteEdgeHandles[edge.id];
        const data: TopologyFlowEdgeData = { edge, highlighted, selected, dimmed };
        return {
          id: edge.id,
          source: edge.source,
          target: edge.target,
          sourceHandle: handles?.sourceHandle ?? "out-right",
          targetHandle: handles?.targetHandle ?? "in-left",
          type: "flowEdge",
          data,
        };
      }),
    [model, layout, spotlight, selectedEdgeId],
  );

  const edgeEndpoints = useMemo(() => {
    if (!selectedEdge) return null;
    const source = model.nodes.find((n) => n.id === selectedEdge.source);
    const target = model.nodes.find((n) => n.id === selectedEdge.target);
    return {
      source: source?.data.name ?? selectedEdge.source,
      target: target?.data.name ?? selectedEdge.target,
    };
  }, [selectedEdge, model]);

  const handleNodeClick = useCallback((nodeId: string) => {
    setSelectedEdgeId(null);
    setFocusedNodeId((prev) => (prev === nodeId ? null : nodeId));
  }, []);

  const handleEdgeClick = useCallback((edgeId: string) => {
    setFocusedNodeId(null);
    setSelectedEdgeId((prev) => (prev === edgeId ? null : edgeId));
  }, []);

  const handlePaneClick = useCallback(() => {
    setFocusedNodeId(null);
    setSelectedEdgeId(null);
  }, []);

  const clearFocus = useCallback(() => {
    setFocusedNodeId(null);
    setSelectedEdgeId(null);
  }, []);

  const summary = model.summary;

  const statusBadge = testing ? (
    <span className="rounded-full bg-sky-500/15 px-2.5 py-0.5 text-[11px] font-medium text-sky-700 dark:text-sky-300">
      正在测速与采集…
    </span>
  ) : report ? (
    <span
      className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
        report.overallOk
          ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
          : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
      }`}
    >
      {report.overallOk ? "全网连通" : "存在异常链路"}
    </span>
  ) : (
    <span className="rounded-full bg-slate-900/8 px-2.5 py-0.5 text-[11px] opacity-65 dark:bg-white/10">
      尚未测试
    </span>
  );

  return (
    <DraggableGlassDialog
      open={open}
      onOpenChange={onOpenChange}
      title="全网互联互通拓扑"
      titleExtra={statusBadge}
      subtitle={
        report
          ? `最近测试时间：${new Date(report.testedAt).toLocaleString("zh-CN")} · 点击任意节点或链路可聚焦高亮并查看详情`
          : "点击「重新测试」以实时检测各站点隧道、跨局域网及漫游设备延迟"
      }
      headerActions={
        <GlassButton
          size="sm"
          material="tinted"
          className="bg-sky-600 text-white"
          disabled={testing || nodes.length === 0}
          onClick={onRetest}
        >
          {testing ? "测试中…" : "重新测试"}
        </GlassButton>
      }
      widthClassName="w-[min(96vw,78rem)]"
      maxHeightClassName="max-h-[92vh]"
      bodyClassName="space-y-4 px-5 py-4"
      maximizable
    >
      {/* 顶部概览指标卡 */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-2xl border border-slate-900/10 bg-white/55 px-3.5 py-2.5 dark:border-white/10 dark:bg-white/[0.04]">
          <div className="text-[11px] opacity-60">在线节点</div>
          <div className="mt-0.5 font-mono text-base font-semibold">
            {summary.activeNodeCount} / {summary.totalNodes}
          </div>
        </div>
        <div className="rounded-2xl border border-slate-900/10 bg-white/55 px-3.5 py-2.5 dark:border-white/10 dark:bg-white/[0.04]">
          <div className="text-[11px] opacity-60">站点链路通过率</div>
          <div className="mt-0.5 font-mono text-base font-semibold">
            {summary.totalSitePings > 0
              ? `${summary.passedSitePings} / ${summary.totalSitePings}`
              : "—"}
          </div>
        </div>
        <div className="rounded-2xl border border-slate-900/10 bg-white/55 px-3.5 py-2.5 dark:border-white/10 dark:bg-white/[0.04]">
          <div className="text-[11px] opacity-60">平均节点延迟</div>
          <div className="mt-0.5 font-mono text-base font-semibold">
            {summary.avgTunnelMs !== undefined ? `${summary.avgTunnelMs.toFixed(1)} ms` : "—"}
          </div>
        </div>
        <div className="rounded-2xl border border-slate-900/10 bg-white/55 px-3.5 py-2.5 dark:border-white/10 dark:bg-white/[0.04]">
          <div className="text-[11px] opacity-60">漫游设备在线 / 平均延迟</div>
          <div className="mt-0.5 flex items-baseline gap-2 font-mono text-base font-semibold">
            <span>
              {summary.onlineRoamingCount} / {summary.clientCount}
            </span>
            {summary.avgRoamingMs !== undefined ? (
              <span className="text-xs font-medium text-indigo-600 dark:text-indigo-300">
                {summary.avgRoamingMs.toFixed(1)} ms
              </span>
            ) : null}
          </div>
        </div>
      </div>

      {/* 拓扑画布 + 详情面板 */}
      <div className="flex flex-col gap-3 lg:flex-row">
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <TopologyToolbar
            viewMode={viewMode}
            onViewModeChange={setViewMode}
            onlyOnlineRoaming={onlyOnlineRoaming}
            onOnlyOnlineRoamingChange={setOnlyOnlineRoaming}
            showSiteLinks={showSiteLinks}
            onShowSiteLinksChange={setShowSiteLinks}
            search={search}
            onSearchChange={setSearch}
            clientCount={summary.clientCount}
            onlineRoamingCount={summary.onlineRoamingCount}
            spot={spotlight}
            onClearFocus={clearFocus}
          />
          <div className="relative h-[min(62vh,42rem)] w-full overflow-hidden rounded-2xl border border-slate-900/10 bg-slate-50/80 dark:border-white/10 dark:bg-slate-950/75">
            {model.nodes.length === 0 ? (
              <div className="flex h-full items-center justify-center text-xs opacity-60">
                尚未配置组网节点，请先完成节点配置后再查看拓扑。
              </div>
            ) : (
              <TopologyCanvas
                nodes={flowNodes}
                edges={flowEdges}
                onNodeClick={handleNodeClick}
                onEdgeClick={handleEdgeClick}
                onPaneClick={handlePaneClick}
              />
            )}
          </div>
        </div>
        <TopologyDetailPanel
          className="lg:w-72 lg:shrink-0"
          selectedEdge={selectedEdge}
          focusedNode={focusedNode}
          edgeEndpoints={edgeEndpoints}
        />
      </div>

      {model.hasStaleClient && report ? (
        <p className="text-[11px] text-amber-600 dark:text-amber-400">
          部分客户端的组网配置在最近一次测试后发生过变更，拓扑状态可能已过期，请点击「重新测试」更新。
        </p>
      ) : null}

      {/* 默认折叠：漫游设备与各节点延迟汇总 */}
      {roamingClients.length > 0 ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium opacity-70">
              漫游设备与各节点延迟 ({roamingClients.length} 台已启用 · {summary.onlineRoamingCount}{" "}
              台在线)
            </span>
            <button
              type="button"
              onClick={() => setShowRoamingDetails((prev) => !prev)}
              className="text-xs font-medium text-sky-600 hover:underline dark:text-sky-400"
            >
              {showRoamingDetails ? "收起明细" : "展开明细"}
            </button>
          </div>

          {showRoamingDetails ? (
            <div className="space-y-2">
              <p className="text-[11px] opacity-55">
                若设备已握手但 Ping 超时，通常为终端系统防火墙拦截了 ICMP 探测包。
              </p>
              <div className="divide-y divide-slate-900/8 overflow-hidden rounded-2xl border border-slate-900/10 bg-white/55 text-xs dark:divide-white/10 dark:border-white/10 dark:bg-white/[0.03]">
                {roamingClients.map((client) => {
                  const statusLabel = testing
                    ? "测速中"
                    : client.reachable
                      ? "已连通"
                      : client.handshakeOnline
                        ? "已握手（禁Ping）"
                        : "未接入";
                  const statusClass = testing
                    ? "bg-sky-500/15 text-sky-700 dark:text-sky-300"
                    : client.reachable
                      ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                      : client.handshakeOnline
                        ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                        : "bg-slate-900/8 opacity-65 dark:bg-white/10";

                  return (
                    <div
                      key={client.clientId}
                      className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold">{client.name}</span>
                          <span className="rounded-md bg-indigo-500/12 px-1.5 py-0.5 font-mono text-[10.5px] text-indigo-700 dark:text-indigo-300">
                            {client.wgAddress}
                          </span>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium ${statusClass}`}
                          >
                            {statusLabel}
                          </span>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                              client.linkMode === "direct"
                                ? "bg-indigo-500/12 text-indigo-700 dark:text-indigo-300"
                                : "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                            }`}
                          >
                            {client.linkMode === "direct" ? "直连各节点" : "经 Hub 转发"}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-[11px] opacity-60">
                          <span>握手: {formatHandshake(client.latestHandshakeSec)}</span>
                          <span>
                            流量: ↓{formatBytesShort(client.rxBytes)} / ↑
                            {formatBytesShort(client.txBytes)}
                          </span>
                          {client.endpoint ? <span>公网: {client.endpoint}</span> : null}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {client.nodeLatencies.map((nl) => (
                          <div
                            key={nl.fromHostId}
                            title={
                              nl.error ?? (nl.packetLoss ? `丢包率: ${nl.packetLoss}` : undefined)
                            }
                            className={`flex items-center gap-1.5 rounded-xl border px-2.5 py-1 font-mono text-[11px] ${
                              testing
                                ? "border-sky-400/40 bg-sky-500/10 text-sky-700 dark:text-sky-300"
                                : nl.ok
                                  ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                                  : client.handshakeOnline
                                    ? "border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                                    : "border-slate-900/10 bg-slate-900/[0.03] opacity-60 dark:border-white/10 dark:bg-white/[0.03]"
                            }`}
                          >
                            <span className="opacity-75">
                              {nl.fromName}
                              {nl.isHub ? "(Hub)" : ""}
                            </span>
                            <span className="font-semibold">
                              {testing
                                ? "…"
                                : nl.ok
                                  ? nl.latencyMs !== undefined
                                    ? `${nl.latencyMs.toFixed(1)} ms`
                                    : "OK"
                                  : client.handshakeOnline
                                    ? "超时"
                                    : "离线"}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* 默认折叠：逐条 Ping 延迟明细 */}
      {report && report.pings.length > 0 ? (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium opacity-70">
              双向连通性探测明细 ({report.pings.length} 条)
            </span>
            <button
              type="button"
              onClick={() => setShowPingDetails((prev) => !prev)}
              className="text-xs font-medium text-sky-600 hover:underline dark:text-sky-400"
            >
              {showPingDetails ? "收起明细" : "展开明细"}
            </button>
          </div>

          {showPingDetails ? (
            <div className="divide-y divide-slate-900/8 overflow-hidden rounded-2xl border border-slate-900/10 bg-white/55 text-xs dark:divide-white/10 dark:border-white/10 dark:bg-white/[0.03]">
              {report.pings.map((p) => (
                <div
                  key={`${p.fromHostId}-${p.toHostId}-${p.targetType}-${p.targetIp}`}
                  className="flex flex-wrap items-center justify-between gap-2 px-4 py-2"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold">{p.fromName}</span>
                    <span className="opacity-50">→</span>
                    <span className="font-semibold">{p.toName}</span>
                    <span
                      className={`rounded-md px-1.5 py-0.5 text-[10px] ${
                        p.targetType === "roaming"
                          ? "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300"
                          : "bg-slate-900/6 dark:bg-white/10"
                      }`}
                    >
                      {p.targetType === "tunnel"
                        ? "隧道 IP"
                        : p.targetType === "lan"
                          ? "局域网"
                          : "漫游设备"}
                    </span>
                    <span className="font-mono opacity-75">{p.targetIp}</span>
                  </div>
                  <span
                    className={`font-mono font-medium ${
                      p.ok
                        ? "text-emerald-600 dark:text-emerald-300"
                        : "text-rose-600 dark:text-rose-300"
                    }`}
                  >
                    {p.ok
                      ? `连通 · ${p.latencyMs !== undefined ? `${p.latencyMs.toFixed(1)} ms` : "OK"}`
                      : (p.error ?? "超时不可达")}
                  </span>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </DraggableGlassDialog>
  );
}
