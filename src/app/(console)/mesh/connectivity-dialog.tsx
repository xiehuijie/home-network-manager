"use client";

import "@xyflow/react/dist/style.css";

import { GlassButton } from "@home-network/liquid-glass";
import {
  Background,
  BackgroundVariant,
  BaseEdge,
  Controls,
  EdgeLabelRenderer,
  Handle,
  Position,
  ReactFlow,
  getBezierPath,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import { useMemo, useState } from "react";

import type {
  MeshClientConfig,
  MeshConnectivityReport,
  MeshNodeConfig,
  MeshNodeRuntimeStatus,
  MeshPingCheckItem,
} from "@/lib/mesh/types";

import { DraggableGlassDialog } from "../components/draggable-glass-dialog";

function formatBytesShort(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let val = bytes / 1024;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 100 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

function formatHandshake(sec: number | undefined): string {
  if (sec === undefined) return "待连入";
  if (sec < 60) return `${sec} 秒前`;
  if (sec < 3600) return `${Math.floor(sec / 60)} 分钟前`;
  return `${Math.floor(sec / 3600)} 小时前`;
}

type SiteNodeData = {
  name: string;
  isHub: boolean;
  wgAddress: string;
  lanCidr: string;
  interfaceName: string;
  active: boolean | null;
  listenPort?: number;
  totalRx: number;
  totalTx: number;
  testing: boolean;
  error?: string;
};

type RoamingClientNodeData = {
  name: string;
  wgAddress: string;
  routeMode: "lan" | "all";
  connected: boolean;
  handshakeText: string;
};

type LatencyEdgeData = {
  kind: "site-link" | "client-link";
  status: "testing" | "ok" | "degraded" | "error" | "idle";
  primaryLabel: string;
  secondaryLabel?: string;
  tooltip?: string;
};

type SiteFlowNode = Node<SiteNodeData, "meshNode">;
type ClientFlowNode = Node<RoamingClientNodeData, "roamingClient">;
type MeshFlowNode = SiteFlowNode | ClientFlowNode;
type MeshFlowEdge = Edge<LatencyEdgeData, "latencyEdge">;

function ServerHubIcon({ isHub }: { isHub: boolean }) {
  return isHub ? (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-4 text-emerald-600 dark:text-emerald-300"
    >
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83" />
    </svg>
  ) : (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-4 text-sky-600 dark:text-sky-300"
    >
      <rect x="3" y="4" width="18" height="6" rx="2" />
      <rect x="3" y="14" width="18" height="6" rx="2" />
      <path d="M7 7h.01M7 17h.01" />
    </svg>
  );
}

function DeviceIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-3.5 text-indigo-600 dark:text-indigo-300"
    >
      <rect x="6" y="2.5" width="12" height="19" rx="2.5" />
      <path d="M11 18.5h2" />
    </svg>
  );
}

function MeshSiteNodeCard({ data }: NodeProps<SiteFlowNode>) {
  const statusDot = data.testing
    ? "bg-sky-400 animate-pulse"
    : data.active === true
      ? "bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.7)]"
      : data.active === false
        ? "bg-rose-500"
        : "bg-slate-400";

  const borderClass = data.testing
    ? "border-sky-400/60 shadow-sky-500/10"
    : data.active === true
      ? data.isHub
        ? "border-emerald-500/50 shadow-emerald-500/10"
        : "border-sky-500/40 shadow-sky-500/10"
      : data.active === false
        ? "border-rose-500/50 shadow-rose-500/10"
        : "border-slate-900/15 dark:border-white/15";

  return (
    <div
      className={`w-60 rounded-2xl border bg-white/92 p-3.5 text-slate-900 shadow-lg backdrop-blur-md dark:bg-slate-900/90 dark:text-slate-100 ${borderClass}`}
    >
      <Handle type="target" position={Position.Left} className="size-2! border-0! bg-sky-500/70!" />
      <Handle
        type="source"
        position={Position.Right}
        className="size-2! border-0! bg-sky-500/70!"
      />
      <Handle
        id="bottom"
        type="source"
        position={Position.Bottom}
        className="size-2! border-0! bg-emerald-500/70!"
      />
      <Handle
        id="top"
        type="target"
        position={Position.Top}
        className="size-2! border-0! bg-sky-500/70!"
      />

      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-xl bg-slate-900/5 dark:bg-white/10">
            <ServerHubIcon isHub={data.isHub} />
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-xs font-semibold">{data.name}</span>
              {data.isHub ? (
                <span className="shrink-0 rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                  Hub
                </span>
              ) : null}
            </div>
            <p className="font-mono text-[10px] opacity-60">
              {data.interfaceName}
              {data.listenPort ? ` · :${data.listenPort}` : ""}
            </p>
          </div>
        </div>
        <span className={`size-2.5 shrink-0 rounded-full ${statusDot}`} />
      </div>

      <div className="mt-2.5 space-y-1 rounded-xl bg-slate-900/[0.035] px-2.5 py-2 font-mono text-[10.5px] dark:bg-white/[0.05]">
        <div className="flex items-center justify-between gap-2">
          <span className="opacity-55">隧道</span>
          <span className="font-medium">{data.wgAddress}</span>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="opacity-55">局域网</span>
          <span className="truncate font-medium">{data.lanCidr || "—"}</span>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="opacity-55">流量</span>
          <span className="opacity-80">
            ↓{formatBytesShort(data.totalRx)} / ↑{formatBytesShort(data.totalTx)}
          </span>
        </div>
      </div>

      {data.error ? (
        <p
          className="mt-2 truncate text-[10px] text-rose-600 dark:text-rose-300"
          title={data.error}
        >
          {data.error}
        </p>
      ) : null}
    </div>
  );
}

function RoamingClientNodeCard({ data }: NodeProps<ClientFlowNode>) {
  return (
    <div
      className={`w-44 rounded-2xl border bg-white/90 px-3 py-2.5 text-slate-900 shadow-md backdrop-blur-md dark:bg-slate-900/90 dark:text-slate-100 ${
        data.connected
          ? "border-indigo-500/45 shadow-indigo-500/10"
          : "border-slate-900/12 dark:border-white/15"
      }`}
    >
      <Handle
        id="top"
        type="target"
        position={Position.Top}
        className="size-2! border-0! bg-indigo-500/70!"
      />
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-lg bg-indigo-500/10">
            <DeviceIcon />
          </span>
          <span className="truncate text-xs font-semibold">{data.name}</span>
        </div>
        <span
          className={`size-2 shrink-0 rounded-full ${
            data.connected ? "bg-emerald-500" : "bg-slate-400"
          }`}
        />
      </div>
      <div className="mt-1.5 flex items-center justify-between font-mono text-[10px] opacity-65">
        <span>{data.wgAddress}</span>
        <span>{data.handshakeText}</span>
      </div>
    </div>
  );
}

function LatencyEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
}: EdgeProps<MeshFlowEdge>) {
  const [edgePath, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
  });

  const status = data?.status ?? "idle";
  const strokeColor =
    status === "testing"
      ? "#38bdf8"
      : status === "ok"
        ? "#10b981"
        : status === "degraded"
          ? "#f59e0b"
          : status === "error"
            ? "#f43f5e"
            : "#94a3b8";

  const pillClass =
    status === "testing"
      ? "border-sky-400/50 bg-sky-50/95 text-sky-700 dark:bg-sky-950/90 dark:text-sky-200"
      : status === "ok"
        ? "border-emerald-500/40 bg-emerald-50/95 text-emerald-800 dark:bg-emerald-950/90 dark:text-emerald-200"
        : status === "degraded"
          ? "border-amber-500/50 bg-amber-50/95 text-amber-800 dark:bg-amber-950/90 dark:text-amber-200"
          : status === "error"
            ? "border-rose-500/50 bg-rose-50/95 text-rose-700 dark:bg-rose-950/90 dark:text-rose-200"
            : "border-slate-300/70 bg-white/90 text-slate-600 dark:border-white/15 dark:bg-slate-900/90 dark:text-slate-300";

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        style={{
          stroke: strokeColor,
          strokeWidth: data?.kind === "client-link" ? 1.8 : 2.4,
          strokeDasharray: status === "idle" || status === "error" ? "5 5" : undefined,
        }}
      />
      {data?.primaryLabel ? (
        <EdgeLabelRenderer>
          <div
            title={data.tooltip}
            style={{
              position: "absolute",
              transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
              pointerEvents: "all",
            }}
            className={`nodrag nopan rounded-full border px-2.5 py-1 text-center font-mono text-[10.5px] leading-tight shadow-sm backdrop-blur-md ${pillClass}`}
          >
            <div className="font-semibold">{data.primaryLabel}</div>
            {data.secondaryLabel ? (
              <div className="mt-0.5 text-[9.5px] opacity-80">{data.secondaryLabel}</div>
            ) : null}
          </div>
        </EdgeLabelRenderer>
      ) : null}
    </>
  );
}

const NODE_TYPES = {
  meshNode: MeshSiteNodeCard,
  roamingClient: RoamingClientNodeCard,
};

const EDGE_TYPES = {
  latencyEdge: LatencyEdge,
};

type MeshConnectivityDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  nodes: MeshNodeConfig[];
  clients: MeshClientConfig[];
  interfaceName: string;
  report: MeshConnectivityReport | null;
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
  testing,
  onRetest,
}: MeshConnectivityDialogProps) {
  const [showDetails, setShowDetails] = useState(false);

  const { flowNodes, flowEdges, summary } = useMemo(() => {
    const runtimeByHost = new Map<string, MeshNodeRuntimeStatus>(
      (report?.nodes ?? []).map((n) => [n.hostId, n]),
    );
    const pings = report?.pings ?? [];
    const enabledClients = clients.filter((c) => c.enabled);

    // 1. 排布站点节点坐标（Hub 靠左/靠上，其余节点均匀分布）
    const sortedNodes = [...nodes].sort((a, b) => Number(b.isHub) - Number(a.isHub));
    const sitePositions = new Map<string, { x: number; y: number }>();

    if (sortedNodes.length === 1) {
      sitePositions.set(sortedNodes[0].hostId, { x: 260, y: 60 });
    } else if (sortedNodes.length === 2) {
      sitePositions.set(sortedNodes[0].hostId, { x: 40, y: 60 });
      sitePositions.set(sortedNodes[1].hostId, { x: 470, y: 60 });
    } else {
      const cx = 300;
      const cy = 140;
      const rx = 250;
      const ry = 115;
      sortedNodes.forEach((n, idx) => {
        const angle = -Math.PI / 2 + (idx * 2 * Math.PI) / sortedNodes.length;
        sitePositions.set(n.hostId, {
          x: Math.round(cx + rx * Math.cos(angle) - 120),
          y: Math.round(cy + ry * Math.sin(angle) - 60),
        });
      });
    }

    const builtNodes: MeshFlowNode[] = sortedNodes.map((n) => {
      const rt = runtimeByHost.get(n.hostId);
      const totalRx = (rt?.peers ?? []).reduce((sum, p) => sum + p.rxBytes, 0);
      const totalTx = (rt?.peers ?? []).reduce((sum, p) => sum + p.txBytes, 0);
      return {
        id: n.hostId,
        type: "meshNode",
        position: sitePositions.get(n.hostId) ?? { x: 60, y: 60 },
        data: {
          name: n.name,
          isHub: n.isHub,
          wgAddress: n.wgAddress,
          lanCidr: n.lanCidr,
          interfaceName: rt?.interfaceName ?? interfaceName,
          active: rt ? rt.active : null,
          listenPort: rt?.listenPort,
          totalRx,
          totalTx,
          testing,
          error: rt?.error,
        },
      };
    });

    // 2. 排布漫游客户端节点在漫游 Hub 下方
    const hubNode = sortedNodes.find((n) => n.isHub) ?? sortedNodes[0];
    const hubPos = hubNode
      ? (sitePositions.get(hubNode.hostId) ?? { x: 40, y: 60 })
      : { x: 40, y: 60 };
    const hubRuntime = hubNode ? runtimeByHost.get(hubNode.hostId) : undefined;
    const peerByPubKey = new Map((hubRuntime?.peers ?? []).map((p) => [p.publicKey, p]));

    const builtEdges: MeshFlowEdge[] = [];

    // 3. 节点两两之间的互联边（汇总双向隧道延迟与跨局域网延迟）
    for (let i = 0; i < sortedNodes.length; i += 1) {
      for (let j = i + 1; j < sortedNodes.length; j += 1) {
        const a = sortedNodes[i];
        const b = sortedNodes[j];
        const pairPings = pings.filter(
          (p) =>
            (p.fromHostId === a.hostId && p.toHostId === b.hostId) ||
            (p.fromHostId === b.hostId && p.toHostId === a.hostId),
        );

        const tunnelPings = pairPings.filter((p) => p.targetType === "tunnel");
        const lanPings = pairPings.filter((p) => p.targetType === "lan");

        const avgOf = (list: MeshPingCheckItem[]): number | undefined => {
          const vals = list.map((p) => p.latencyMs).filter((v): v is number => v !== undefined);
          if (vals.length === 0) return undefined;
          return vals.reduce((s, v) => s + v, 0) / vals.length;
        };

        let status: LatencyEdgeData["status"] = "idle";
        let primaryLabel = "待测试";

        if (testing) {
          status = "testing";
          primaryLabel = "测速中…";
        } else if (pairPings.length > 0) {
          const allOk = pairPings.every((p) => p.ok);
          const anyOk = pairPings.some((p) => p.ok);
          status = allOk ? "ok" : anyOk ? "degraded" : "error";

          const tunnelAvg = avgOf(tunnelPings.filter((p) => p.ok));
          const lanAvg = avgOf(lanPings.filter((p) => p.ok));

          if (allOk) {
            // 若隧道延迟疑似命中本机地址（< 0.5ms）而跨 LAN 延迟正常，优先展示真实跨站点延迟
            const displayMs =
              tunnelAvg !== undefined && lanAvg !== undefined && tunnelAvg < 0.5 && lanAvg >= 1
                ? lanAvg
                : (tunnelAvg ?? lanAvg);
            primaryLabel = displayMs !== undefined ? `${displayMs.toFixed(1)} ms` : "已连通";
          } else if (anyOk) {
            const displayMs = avgOf(pairPings.filter((p) => p.ok));
            primaryLabel =
              displayMs !== undefined ? `部分连通 · ${displayMs.toFixed(1)} ms` : "部分连通";
          } else {
            primaryLabel = "不可达";
          }
        }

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

        builtEdges.push({
          id: `link-${a.hostId}-${b.hostId}`,
          source: a.hostId,
          target: b.hostId,
          type: "latencyEdge",
          animated: status === "ok" || status === "testing",
          data: {
            kind: "site-link",
            status,
            primaryLabel,
            tooltip: tooltipLines.join("\n"),
          },
        });
      }
    }

    // 4. 添加漫游客户端节点与连线
    if (hubNode && enabledClients.length > 0) {
      const spacing = 205;
      const startX = Math.max(
        20,
        hubPos.x + 120 - ((enabledClients.length - 1) * spacing) / 2 - 88,
      );
      const clientY = hubPos.y + 230;

      enabledClients.forEach((client, idx) => {
        const peer = peerByPubKey.get(client.publicKey);
        const connected = Boolean(
          peer?.latestHandshakeSec !== undefined && peer.latestHandshakeSec < 300,
        );
        const handshakeText = formatHandshake(peer?.latestHandshakeSec);
        const clientNodeId = `client-${client.id}`;

        builtNodes.push({
          id: clientNodeId,
          type: "roamingClient",
          position: { x: Math.round(startX + idx * spacing), y: clientY },
          data: {
            name: client.name,
            wgAddress: client.wgAddress,
            routeMode: client.routeMode,
            connected,
            handshakeText,
          },
        });

        builtEdges.push({
          id: `roam-${hubNode.hostId}-${client.id}`,
          source: hubNode.hostId,
          sourceHandle: "bottom",
          target: clientNodeId,
          targetHandle: "top",
          type: "latencyEdge",
          animated: connected || testing,
          data: {
            kind: "client-link",
            status: testing ? "testing" : connected ? "ok" : "idle",
            primaryLabel: connected ? `已接入 · ${handshakeText}` : handshakeText,
            secondaryLabel: peer
              ? `↓${formatBytesShort(peer.rxBytes)} / ↑${formatBytesShort(peer.txBytes)}`
              : undefined,
            tooltip: peer?.endpoint ? `对端公网: ${peer.endpoint}` : "尚未收到漫游客户端握手",
          },
        });
      });
    }

    // 5. 统计摘要
    const activeNodeCount = (report?.nodes ?? []).filter((n) => n.active).length;
    const passedPings = pings.filter((p) => p.ok);
    const tunnelLatencies = passedPings
      .filter((p) => p.targetType === "tunnel" && p.latencyMs !== undefined)
      .map((p) => p.latencyMs as number);
    const avgTunnelMs =
      tunnelLatencies.length > 0
        ? tunnelLatencies.reduce((s, v) => s + v, 0) / tunnelLatencies.length
        : undefined;

    return {
      flowNodes: builtNodes,
      flowEdges: builtEdges,
      summary: {
        activeNodeCount,
        totalNodes: nodes.length,
        passedPings: passedPings.length,
        totalPings: pings.length,
        avgTunnelMs,
        clientCount: enabledClients.length,
      },
    };
  }, [clients, interfaceName, nodes, report, testing]);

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
          ? `最近测试时间：${new Date(report.testedAt).toLocaleString("zh-CN")} · 支持滚轮缩放与画布拖动`
          : "点击「重新测试」以实时检测各站点隧道与跨局域网延迟"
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
      widthClassName="w-[min(96vw,76rem)]"
      maxHeightClassName="max-h-[92vh]"
      bodyClassName="space-y-4 px-5 py-4"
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
          <div className="text-[11px] opacity-60">链路通过率</div>
          <div className="mt-0.5 font-mono text-base font-semibold">
            {summary.totalPings > 0 ? `${summary.passedPings} / ${summary.totalPings}` : "—"}
          </div>
        </div>
        <div className="rounded-2xl border border-slate-900/10 bg-white/55 px-3.5 py-2.5 dark:border-white/10 dark:bg-white/[0.04]">
          <div className="text-[11px] opacity-60">平均节点延迟</div>
          <div className="mt-0.5 font-mono text-base font-semibold">
            {summary.avgTunnelMs !== undefined ? `${summary.avgTunnelMs.toFixed(1)} ms` : "—"}
          </div>
        </div>
        <div className="rounded-2xl border border-slate-900/10 bg-white/55 px-3.5 py-2.5 dark:border-white/10 dark:bg-white/[0.04]">
          <div className="text-[11px] opacity-60">已启用漫游客户端</div>
          <div className="mt-0.5 font-mono text-base font-semibold">{summary.clientCount} 台</div>
        </div>
      </div>

      {/* 交互式 GUI 拓扑画布 */}
      <div className="h-[34rem] w-full overflow-hidden rounded-2xl border border-slate-900/10 bg-slate-50/80 dark:border-white/10 dark:bg-slate-950/75">
        <ReactFlow
          nodes={flowNodes}
          edges={flowEdges}
          nodeTypes={NODE_TYPES}
          edgeTypes={EDGE_TYPES}
          fitView
          fitViewOptions={{ padding: 0.22 }}
          proOptions={{ hideAttribution: true }}
          nodesConnectable={false}
          elementsSelectable={false}
          minZoom={0.5}
          maxZoom={1.6}
        >
          <Background variant={BackgroundVariant.Dots} gap={18} size={1.1} />
          <Controls showInteractive={false} />
        </ReactFlow>
      </div>

      {/* 可展开的逐条 Ping 延迟明细 */}
      {report && report.pings.length > 0 ? (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium opacity-70">
              双向连通性探测明细 ({report.pings.length} 条)
            </span>
            <button
              type="button"
              onClick={() => setShowDetails((prev) => !prev)}
              className="text-xs font-medium text-sky-600 hover:underline dark:text-sky-400"
            >
              {showDetails ? "收起明细" : "展开明细"}
            </button>
          </div>

          {showDetails ? (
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
                    <span className="rounded-md bg-slate-900/6 px-1.5 py-0.5 text-[10px] dark:bg-white/10">
                      {p.targetType === "tunnel" ? "隧道 IP" : "局域网"}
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
