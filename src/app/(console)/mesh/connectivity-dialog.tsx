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
  MeshRoamingClientStatus,
  MeshRoamingNodeLatency,
} from "@/lib/mesh/types";

import { DraggableGlassDialog } from "../components/draggable-glass-dialog";

type TopologyViewMode = "all" | "sites" | "roaming";
type LabelDensityMode = "auto" | "all" | "minimal";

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
  roamingInterfaceName?: string;
  roamingActive?: boolean;
  roamingListenPort?: number;
  totalRx: number;
  totalTx: number;
  testing: boolean;
  focused: boolean;
  dimmed: boolean;
  error?: string;
};

type RoamingClientNodeData = {
  name: string;
  wgAddress: string;
  routeMode: "lan" | "all";
  handshakeOnline: boolean;
  reachable: boolean;
  handshakeText: string;
  rxBytes: number;
  txBytes: number;
  reachableNodeCount: number;
  totalNodeCount: number;
  testing: boolean;
  focused: boolean;
  dimmed: boolean;
};

type LatencyEdgeData = {
  kind: "site-link" | "client-hub-link" | "client-relay-link";
  status: "testing" | "ok" | "degraded" | "error" | "idle";
  primaryLabel: string;
  secondaryLabel?: string;
  tooltip?: string;
  showLabel: boolean;
  dimmed: boolean;
  highlighted: boolean;
  /** 沿连线方向的标签偏移比例（-0.25 ~ 0.25），用于避免多条连线标签在中心重叠 */
  labelOffset?: number;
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

  const borderClass = data.focused
    ? "border-sky-500 ring-2 ring-sky-500/35 shadow-sky-500/20"
    : data.testing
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
      className={`w-60 cursor-pointer rounded-2xl border bg-white/92 p-3.5 text-slate-900 shadow-lg backdrop-blur-md transition-opacity duration-200 dark:bg-slate-900/90 dark:text-slate-100 ${borderClass} ${
        data.dimmed ? "opacity-25" : "opacity-100"
      }`}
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
          <span className="opacity-55">累计流量</span>
          <span className="opacity-80">
            ↓{formatBytesShort(data.totalRx)} / ↑{formatBytesShort(data.totalTx)}
          </span>
        </div>
        {data.roamingInterfaceName ? (
          <div className="flex items-center justify-between gap-2">
            <span className="opacity-55">漫游接口</span>
            <span
              className={`font-medium ${
                data.roamingActive
                  ? "text-emerald-600 dark:text-emerald-300"
                  : "text-rose-600 dark:text-rose-300"
              }`}
            >
              {data.roamingInterfaceName}
              {data.roamingListenPort ? `:${data.roamingListenPort}` : ""}
            </span>
          </div>
        ) : null}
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
  const statusDot = data.testing
    ? "bg-sky-400 animate-pulse"
    : data.reachable
      ? "bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.7)]"
      : data.handshakeOnline
        ? "bg-amber-400"
        : "bg-slate-400";

  const borderClass = data.focused
    ? "border-indigo-500 ring-2 ring-indigo-500/35 shadow-indigo-500/20"
    : data.testing
      ? "border-sky-400/55 shadow-sky-500/10"
      : data.reachable
        ? "border-indigo-500/50 shadow-indigo-500/10"
        : data.handshakeOnline
          ? "border-amber-400/50 shadow-amber-500/10"
          : "border-slate-900/12 dark:border-white/15";

  return (
    <div
      className={`w-48 cursor-pointer rounded-2xl border bg-white/92 px-3 py-2.5 text-slate-900 shadow-md backdrop-blur-md transition-opacity duration-200 dark:bg-slate-900/90 dark:text-slate-100 ${borderClass} ${
        data.dimmed ? "opacity-25" : "opacity-100"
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
        <span className={`size-2 shrink-0 rounded-full ${statusDot}`} />
      </div>
      <div className="mt-1.5 flex items-center justify-between font-mono text-[10px] opacity-65">
        <span>{data.wgAddress}</span>
        <span>{data.handshakeText}</span>
      </div>
      <div className="mt-1.5 flex items-center justify-between rounded-lg bg-slate-900/[0.035] px-2 py-1 font-mono text-[9.5px] opacity-75 dark:bg-white/[0.05]">
        <span>
          可达 {data.reachableNodeCount}/{data.totalNodeCount}
        </span>
        <span>
          ↓{formatBytesShort(data.rxBytes)} / ↑{formatBytesShort(data.txBytes)}
        </span>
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
  const [edgePath, midX, midY] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
  });

  const offset = data?.labelOffset ?? 0;
  const labelX = midX + (targetX - sourceX) * offset;
  const labelY = midY + (targetY - sourceY) * offset;

  const status = data?.status ?? "idle";
  const dimmed = Boolean(data?.dimmed);
  const highlighted = Boolean(data?.highlighted);
  const isRelay = data?.kind === "client-relay-link";

  const strokeColor =
    status === "testing"
      ? "#38bdf8"
      : status === "ok"
        ? isRelay
          ? "#6366f1"
          : "#10b981"
        : status === "degraded"
          ? "#f59e0b"
          : status === "error"
            ? "#f43f5e"
            : "#94a3b8";

  const pillClass =
    status === "testing"
      ? "border-sky-400/50 bg-sky-50/95 text-sky-700 dark:bg-sky-950/90 dark:text-sky-200"
      : status === "ok"
        ? isRelay
          ? "border-indigo-500/40 bg-indigo-50/95 text-indigo-800 dark:bg-indigo-950/90 dark:text-indigo-200"
          : "border-emerald-500/40 bg-emerald-50/95 text-emerald-800 dark:bg-emerald-950/90 dark:text-emerald-200"
        : status === "degraded"
          ? "border-amber-500/50 bg-amber-50/95 text-amber-800 dark:bg-amber-950/90 dark:text-amber-200"
          : status === "error"
            ? "border-rose-500/50 bg-rose-50/95 text-rose-700 dark:bg-rose-950/90 dark:text-rose-200"
            : "border-slate-300/70 bg-white/90 text-slate-600 dark:border-white/15 dark:bg-slate-900/90 dark:text-slate-300";

  const strokeWidth = highlighted ? 2.8 : data?.kind === "site-link" ? 2.4 : isRelay ? 1.5 : 1.9;

  const strokeDasharray =
    status === "idle" || status === "error" ? "5 5" : isRelay ? "6 3" : undefined;

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        style={{
          stroke: strokeColor,
          strokeWidth,
          strokeDasharray,
          opacity: dimmed ? 0.14 : highlighted ? 1 : isRelay ? 0.78 : 0.92,
          transition: "opacity 180ms ease, stroke-width 180ms ease",
        }}
      />
      {data?.showLabel && data?.primaryLabel && !dimmed ? (
        <EdgeLabelRenderer>
          <div
            title={data.tooltip}
            style={{
              position: "absolute",
              transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
              pointerEvents: "all",
              zIndex: highlighted ? 20 : 10,
            }}
            className={`nodrag nopan rounded-full border px-2.5 py-0.5 text-center font-mono text-[10px] leading-tight shadow-sm backdrop-blur-md transition-transform ${pillClass} ${
              highlighted ? "scale-105 shadow-md" : ""
            }`}
          >
            <div className="font-semibold whitespace-nowrap">{data.primaryLabel}</div>
            {data.secondaryLabel ? (
              <div className="mt-0.5 text-[9px] whitespace-nowrap opacity-80">
                {data.secondaryLabel}
              </div>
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
  const [showRoamingDetails, setShowRoamingDetails] = useState(false);
  const [showPingDetails, setShowPingDetails] = useState(false);
  const [viewMode, setViewMode] = useState<TopologyViewMode>("all");
  const [onlyOnlineRoaming, setOnlyOnlineRoaming] = useState(false);
  const [labelDensity, setLabelDensity] = useState<LabelDensityMode>("auto");
  const [focusedNodeId, setFocusedNodeId] = useState<string | null>(null);

  const { flowNodes, flowEdges, roamingClients, summary, focusedLabel, autoMinimalActive } =
    useMemo(() => {
      const runtimeByHost = new Map<string, MeshNodeRuntimeStatus>(
        (report?.nodes ?? []).map((n) => [n.hostId, n]),
      );
      const pings = report?.pings ?? [];
      const enabledClients = clients.filter((c) => c.enabled);

      // 1. 站点节点排序（Hub 靠前）与自适应排布（支持 1 ~ N 台节点）
      const sortedNodes = [...nodes].sort((a, b) => Number(b.isHub) - Number(a.isHub));
      const hubNode = sortedNodes.find((n) => n.isHub) ?? sortedNodes[0];
      const hubRuntime = hubNode ? runtimeByHost.get(hubNode.hostId) : undefined;
      const hubRoamingPeers = hubRuntime?.roamingInterface?.peers ?? hubRuntime?.peers ?? [];
      const peerByPubKey = new Map(hubRoamingPeers.map((p) => [p.publicKey, p]));
      const reportRoamingById = new Map<string, MeshRoamingClientStatus>(
        (report?.roamingClients ?? []).map((item) => [item.clientId, item]),
      );

      // 2. 汇总所有已启用漫游客户端状态
      const allRoamingClients: MeshRoamingClientStatus[] = enabledClients.map((client) => {
        const fromReport = reportRoamingById.get(client.id);
        if (fromReport) return fromReport;

        const peer = peerByPubKey.get(client.publicKey);
        const handshakeOnline = Boolean(
          peer?.latestHandshakeSec !== undefined && peer.latestHandshakeSec < 300,
        );
        const clientNodeId = `client-${client.id}`;
        const nodeLatencies: MeshRoamingNodeLatency[] = sortedNodes.map((n) => {
          const ping = pings.find(
            (p) =>
              p.targetType === "roaming" &&
              p.fromHostId === n.hostId &&
              p.toHostId === clientNodeId,
          );
          return {
            fromHostId: n.hostId,
            fromName: n.name,
            isHub: n.isHub,
            ok: Boolean(ping?.ok),
            latencyMs: ping?.latencyMs,
            packetLoss: ping?.packetLoss,
            error: ping?.error,
          };
        });
        return {
          clientId: client.id,
          name: client.name,
          wgAddress: client.wgAddress,
          routeMode: client.routeMode,
          endpoint: peer?.endpoint,
          latestHandshakeSec: peer?.latestHandshakeSec,
          rxBytes: peer?.rxBytes ?? 0,
          txBytes: peer?.txBytes ?? 0,
          handshakeOnline,
          reachable: nodeLatencies.some((l) => l.ok),
          nodeLatencies,
        };
      });

      const visibleRoamingClients =
        viewMode === "sites"
          ? []
          : onlyOnlineRoaming
            ? allRoamingClients.filter((c) => c.reachable || c.handshakeOnline)
            : allRoamingClients;

      // 校验当前 focusedNodeId 是否仍在可见集合内
      const visibleNodeIds = new Set<string>([
        ...sortedNodes.map((n) => n.hostId),
        ...visibleRoamingClients.map((c) => `client-${c.clientId}`),
      ]);
      const activeFocusId =
        focusedNodeId && visibleNodeIds.has(focusedNodeId) ? focusedNodeId : null;

      // 计算站点与漫游客户端的自适应分层坐标
      const siteSpacing = sortedNodes.length <= 2 ? 430 : 320;
      const sitePositions = new Map<string, { x: number; y: number }>();
      const siteRowWidth = Math.max(240, (sortedNodes.length - 1) * siteSpacing + 240);
      const canvasCenterX = Math.max(420, Math.round(siteRowWidth / 2) + 40);

      sortedNodes.forEach((n, idx) => {
        const startX = canvasCenterX - siteRowWidth / 2;
        // 3 个以上节点时中间略微上拱，让水平两两连线更舒展
        const archOffset =
          sortedNodes.length >= 3 && idx > 0 && idx < sortedNodes.length - 1 ? -32 : 0;
        sitePositions.set(n.hostId, {
          x: Math.round(startX + idx * siteSpacing),
          y: 50 + archOffset,
        });
      });

      // 计算聚焦关系（用于高亮与弱化）
      const isEdgeConnectedToFocus = (source: string, target: string): boolean => {
        if (!activeFocusId) return false;
        return source === activeFocusId || target === activeFocusId;
      };

      const connectedNodeIds = new Set<string>();
      if (activeFocusId) {
        connectedNodeIds.add(activeFocusId);
      }

      // 3. 预构建所有边（站点两两之间 + 各节点与各漫游设备两两之间）
      type PendingEdge = {
        id: string;
        source: string;
        target: string;
        sourceHandle?: string;
        targetHandle?: string;
        animated: boolean;
        kind: LatencyEdgeData["kind"];
        status: LatencyEdgeData["status"];
        primaryLabel: string;
        secondaryLabel?: string;
        tooltip?: string;
        labelOffset?: number;
      };

      const pendingEdges: PendingEdge[] = [];

      // 3a. 站点两两之间的互联边（汇总延迟 + 累计流量）
      if (viewMode !== "roaming") {
        for (let i = 0; i < sortedNodes.length; i += 1) {
          for (let j = i + 1; j < sortedNodes.length; j += 1) {
            const a = sortedNodes[i];
            const b = sortedNodes[j];
            const pairPings = pings.filter(
              (p) =>
                p.targetType !== "roaming" &&
                ((p.fromHostId === a.hostId && p.toHostId === b.hostId) ||
                  (p.fromHostId === b.hostId && p.toHostId === a.hostId)),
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

            // 从两端 wg show peer 数据提取隧道累计流量
            const rtA = runtimeByHost.get(a.hostId);
            const rtB = runtimeByHost.get(b.hostId);
            const peerAB = rtA?.peers.find((p) => p.publicKey === b.publicKey);
            const peerBA = rtB?.peers.find((p) => p.publicKey === a.publicKey);
            const rxBytes = peerAB?.rxBytes ?? peerBA?.txBytes ?? 0;
            const txBytes = peerAB?.txBytes ?? peerBA?.rxBytes ?? 0;
            const trafficLabel =
              rxBytes > 0 || txBytes > 0
                ? `↓${formatBytesShort(rxBytes)} / ↑${formatBytesShort(txBytes)}`
                : undefined;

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
            if (trafficLabel) {
              tooltipLines.push(`隧道累计流量: ${trafficLabel}`);
            }

            if (isEdgeConnectedToFocus(a.hostId, b.hostId)) {
              connectedNodeIds.add(a.hostId);
              connectedNodeIds.add(b.hostId);
            }

            pendingEdges.push({
              id: `link-${a.hostId}-${b.hostId}`,
              source: a.hostId,
              target: b.hostId,
              animated: status === "ok" || status === "testing",
              kind: "site-link",
              status,
              primaryLabel,
              secondaryLabel: trafficLabel,
              tooltip: tooltipLines.join("\n"),
              labelOffset: 0,
            });
          }
        }
      }

      // 3b. 每个站点节点 ↔ 每个可见漫游设备两两相连
      visibleRoamingClients.forEach((clientStatus, clientIdx) => {
        const clientNodeId = `client-${clientStatus.clientId}`;
        const handshakeText = formatHandshake(clientStatus.latestHandshakeSec);
        const clientTraffic =
          clientStatus.rxBytes > 0 || clientStatus.txBytes > 0
            ? `↓${formatBytesShort(clientStatus.rxBytes)} / ↑${formatBytesShort(clientStatus.txBytes)}`
            : undefined;

        sortedNodes.forEach((node, nodeIdx) => {
          const isHubLink = node.isHub || (hubNode ? node.hostId === hubNode.hostId : false);
          const nl = clientStatus.nodeLatencies.find((l) => l.fromHostId === node.hostId);

          let edgeStatus: LatencyEdgeData["status"] = "idle";
          let primaryLabel = isHubLink ? handshakeText : "离线";

          if (testing) {
            edgeStatus = "testing";
            primaryLabel = "测速中…";
          } else if (nl?.ok) {
            edgeStatus = "ok";
            primaryLabel = nl.latencyMs !== undefined ? `${nl.latencyMs.toFixed(1)} ms` : "已连通";
          } else if (clientStatus.handshakeOnline) {
            edgeStatus = "degraded";
            primaryLabel = isHubLink ? "已握手 · 禁Ping" : "转发超时";
          } else if (clientStatus.reachable) {
            edgeStatus = "error";
            primaryLabel = "转发不可达";
          } else {
            edgeStatus = "idle";
            primaryLabel = isHubLink ? handshakeText : "未接入";
          }

          const secondaryLabel = isHubLink
            ? clientTraffic
            : nl?.ok
              ? `经 ${hubNode?.name ?? "Hub"} 转发`
              : undefined;

          const tooltipLines: string[] = [
            `${node.name}${isHubLink ? " (Hub 直连)" : ` (经 ${hubNode?.name ?? "Hub"} 转发)`} → ${clientStatus.name} (${clientStatus.wgAddress})`,
            `延迟: ${
              nl?.ok
                ? nl.latencyMs !== undefined
                  ? `${nl.latencyMs.toFixed(1)} ms${nl.packetLoss ? ` · 丢包 ${nl.packetLoss}` : ""}`
                  : "连通"
                : (nl?.error ?? "不可达/离线")
            }`,
          ];
          if (isHubLink && clientTraffic) {
            tooltipLines.push(`漫游累计流量: ${clientTraffic}`);
          }
          if (clientStatus.endpoint) {
            tooltipLines.push(`对端公网: ${clientStatus.endpoint}`);
          }

          if (isEdgeConnectedToFocus(node.hostId, clientNodeId)) {
            connectedNodeIds.add(node.hostId);
            connectedNodeIds.add(clientNodeId);
          }

          // 根据节点与客户端索引微调标签沿路径的偏移，避免交叉连线上的标签重叠
          const offsetStep =
            sortedNodes.length <= 1
              ? 0
              : ((nodeIdx - (sortedNodes.length - 1) / 2) / Math.max(1, sortedNodes.length - 1)) *
                  0.26 +
                (clientIdx % 2 === 0 ? -0.04 : 0.04);

          pendingEdges.push({
            id: `roam-${node.hostId}-${clientStatus.clientId}`,
            source: node.hostId,
            sourceHandle: "bottom",
            target: clientNodeId,
            targetHandle: "top",
            animated: edgeStatus === "ok" || edgeStatus === "testing",
            kind: isHubLink ? "client-hub-link" : "client-relay-link",
            status: edgeStatus,
            primaryLabel,
            secondaryLabel,
            tooltip: tooltipLines.join("\n"),
            labelOffset: offsetStep,
          });
        });
      });

      // 当总连线较多（> 6 条）且处于 auto 密度模式时，自动仅展示站点边与 Hub 主连线标签，点击任意节点即展开全部连线标签
      const autoMinimal = labelDensity === "auto" && pendingEdges.length > 6 && !activeFocusId;

      const builtEdges: MeshFlowEdge[] = pendingEdges.map((edge) => {
        const highlighted = isEdgeConnectedToFocus(edge.source, edge.target);
        const dimmed = Boolean(activeFocusId && !highlighted);

        let showLabel = true;
        if (highlighted) {
          showLabel = true;
        } else if (dimmed) {
          showLabel = false;
        } else if (labelDensity === "minimal" || autoMinimal) {
          // 精简态下优先保留站点互联和活跃/主链路标签，减少视觉拥挤
          showLabel = edge.kind === "site-link" || edge.status === "ok";
        }

        return {
          id: edge.id,
          source: edge.source,
          sourceHandle: edge.sourceHandle,
          target: edge.target,
          targetHandle: edge.targetHandle,
          type: "latencyEdge",
          animated: edge.animated && !dimmed,
          data: {
            kind: edge.kind,
            status: edge.status,
            primaryLabel: edge.primaryLabel,
            secondaryLabel: edge.secondaryLabel,
            tooltip: edge.tooltip,
            showLabel,
            dimmed,
            highlighted,
            labelOffset: edge.labelOffset,
          },
        };
      });

      // 4. 构建站点节点与漫游客户端节点（支持多行自动排布）
      const builtNodes: MeshFlowNode[] = sortedNodes.map((n) => {
        const rt = runtimeByHost.get(n.hostId);
        const mainPeers = rt?.peers ?? [];
        const roamPeers = rt?.roamingInterface?.peers ?? [];
        const totalRx =
          mainPeers.reduce((sum, p) => sum + p.rxBytes, 0) +
          roamPeers.reduce((sum, p) => sum + p.rxBytes, 0);
        const totalTx =
          mainPeers.reduce((sum, p) => sum + p.txBytes, 0) +
          roamPeers.reduce((sum, p) => sum + p.txBytes, 0);
        const focused = activeFocusId === n.hostId;
        const dimmed = Boolean(activeFocusId && !connectedNodeIds.has(n.hostId));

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
            roamingInterfaceName: rt?.roamingInterface?.interfaceName,
            roamingActive: rt?.roamingInterface?.active,
            roamingListenPort: rt?.roamingInterface?.listenPort,
            totalRx,
            totalTx,
            testing,
            focused,
            dimmed,
            error: rt?.error ?? rt?.roamingInterface?.error,
          },
        };
      });

      // 漫游客户端分层排布（每行最多 4 台，居中对齐）
      const maxPerRow = 4;
      const clientSpacingX = 235;
      const clientSpacingY = 140;
      const baseClientY = 355;

      visibleRoamingClients.forEach((clientStatus, idx) => {
        const row = Math.floor(idx / maxPerRow);
        const col = idx % maxPerRow;
        const itemsInRow = Math.min(maxPerRow, visibleRoamingClients.length - row * maxPerRow);
        const rowWidth = (itemsInRow - 1) * clientSpacingX + 192;
        const rowStartX = canvasCenterX - rowWidth / 2;
        const clientNodeId = `client-${clientStatus.clientId}`;
        const focused = activeFocusId === clientNodeId;
        const dimmed = Boolean(activeFocusId && !connectedNodeIds.has(clientNodeId));

        builtNodes.push({
          id: clientNodeId,
          type: "roamingClient",
          position: {
            x: Math.round(rowStartX + col * clientSpacingX),
            y: baseClientY + row * clientSpacingY,
          },
          data: {
            name: clientStatus.name,
            wgAddress: clientStatus.wgAddress,
            routeMode: clientStatus.routeMode,
            handshakeOnline: clientStatus.handshakeOnline,
            reachable: clientStatus.reachable,
            handshakeText: formatHandshake(clientStatus.latestHandshakeSec),
            rxBytes: clientStatus.rxBytes,
            txBytes: clientStatus.txBytes,
            reachableNodeCount: clientStatus.nodeLatencies.filter((l) => l.ok).length,
            totalNodeCount: sortedNodes.length,
            testing,
            focused,
            dimmed,
          },
        });
      });

      // 5. 统计摘要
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

      const onlineRoamingCount = allRoamingClients.filter(
        (c) => c.reachable || c.handshakeOnline,
      ).length;
      const roamingLatencies = pings
        .filter((p) => p.targetType === "roaming" && p.ok && p.latencyMs !== undefined)
        .map((p) => p.latencyMs as number);
      const avgRoamingMs =
        roamingLatencies.length > 0
          ? roamingLatencies.reduce((s, v) => s + v, 0) / roamingLatencies.length
          : undefined;

      let focusName: string | null = null;
      if (activeFocusId) {
        const matchedSite = sortedNodes.find((n) => n.hostId === activeFocusId);
        if (matchedSite) {
          focusName = `站点 · ${matchedSite.name}`;
        } else {
          const matchedClient = allRoamingClients.find(
            (c) => `client-${c.clientId}` === activeFocusId,
          );
          if (matchedClient) focusName = `漫游 · ${matchedClient.name}`;
        }
      }

      return {
        flowNodes: builtNodes,
        flowEdges: builtEdges,
        roamingClients: allRoamingClients,
        focusedLabel: focusName,
        autoMinimalActive: autoMinimal,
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
    }, [
      clients,
      focusedNodeId,
      interfaceName,
      labelDensity,
      nodes,
      onlyOnlineRoaming,
      report,
      testing,
      viewMode,
    ]);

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
          ? `最近测试时间：${new Date(report.testedAt).toLocaleString("zh-CN")} · 点击任意节点或漫游设备可聚焦其全部连线`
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

      {/* 交互式 GUI 拓扑画布（带视图过滤、聚焦高亮与密度控制工具栏） */}
      <div className="relative h-[35rem] w-full overflow-hidden rounded-2xl border border-slate-900/10 bg-slate-50/80 dark:border-white/10 dark:bg-slate-950/75">
        {/* 画布顶部悬浮工具栏 */}
        <div className="pointer-events-none absolute inset-x-3 top-3 z-20 flex flex-wrap items-center justify-between gap-2">
          <div className="pointer-events-auto flex flex-wrap items-center gap-1.5 rounded-xl border border-slate-900/10 bg-white/85 p-1 text-[11px] shadow-sm backdrop-blur-md dark:border-white/10 dark:bg-slate-900/85">
            {(
              [
                { value: "all", label: "全网拓扑" },
                { value: "sites", label: "仅站点" },
                { value: "roaming", label: "仅漫游链路" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setViewMode(opt.value)}
                className={`rounded-lg px-2.5 py-1 font-medium transition ${
                  viewMode === opt.value
                    ? "bg-sky-600 text-white shadow-xs"
                    : "opacity-70 hover:bg-slate-900/5 hover:opacity-100 dark:hover:bg-white/10"
                }`}
              >
                {opt.label}
              </button>
            ))}

            {summary.clientCount > 0 && viewMode !== "sites" ? (
              <>
                <span className="mx-0.5 h-3.5 w-px bg-slate-900/15 dark:bg-white/15" />
                <button
                  type="button"
                  onClick={() => setOnlyOnlineRoaming((prev) => !prev)}
                  className={`rounded-lg px-2.5 py-1 font-medium transition ${
                    onlyOnlineRoaming
                      ? "bg-indigo-600 text-white shadow-xs"
                      : "opacity-70 hover:bg-slate-900/5 hover:opacity-100 dark:hover:bg-white/10"
                  }`}
                >
                  仅看在线漫游 ({summary.onlineRoamingCount})
                </button>
              </>
            ) : null}

            <span className="mx-0.5 h-3.5 w-px bg-slate-900/15 dark:bg-white/15" />
            <button
              type="button"
              onClick={() =>
                setLabelDensity((prev) =>
                  prev === "all" ? "minimal" : prev === "minimal" ? "auto" : "all",
                )
              }
              title="切换连线延迟/流量标签显示密度；连线过多时自动精简，点击任意节点可完整展开"
              className="rounded-lg px-2.5 py-1 font-medium opacity-75 transition hover:bg-slate-900/5 hover:opacity-100 dark:hover:bg-white/10"
            >
              标签：
              {labelDensity === "all"
                ? "全部"
                : labelDensity === "minimal"
                  ? "精简"
                  : autoMinimalActive
                    ? "自动(精简)"
                    : "自动"}
            </button>
          </div>

          <div className="pointer-events-auto flex items-center gap-2 rounded-xl border border-slate-900/10 bg-white/85 px-2.5 py-1.5 text-[11px] shadow-sm backdrop-blur-md dark:border-white/10 dark:bg-slate-900/85">
            {focusedLabel ? (
              <>
                <span className="font-medium text-sky-700 dark:text-sky-300">
                  聚焦：{focusedLabel}
                </span>
                <button
                  type="button"
                  onClick={() => setFocusedNodeId(null)}
                  className="rounded-md bg-slate-900/8 px-2 py-0.5 font-medium hover:bg-slate-900/15 dark:bg-white/10 dark:hover:bg-white/20"
                >
                  清除聚焦
                </button>
              </>
            ) : (
              <span className="opacity-65">
                点击节点/漫游设备聚焦连线 · 实线直连 / 虚线经 Hub 转发
              </span>
            )}
          </div>
        </div>

        <ReactFlow
          nodes={flowNodes}
          edges={flowEdges}
          nodeTypes={NODE_TYPES}
          edgeTypes={EDGE_TYPES}
          fitView
          fitViewOptions={{ padding: 0.24 }}
          proOptions={{ hideAttribution: true }}
          nodesConnectable={false}
          elementsSelectable={false}
          onNodeClick={(_event, node) => {
            setFocusedNodeId((prev) => (prev === node.id ? null : node.id));
          }}
          onPaneClick={() => setFocusedNodeId(null)}
          minZoom={0.4}
          maxZoom={1.6}
        >
          <Background variant={BackgroundVariant.Dots} gap={18} size={1.1} />
          <Controls showInteractive={false} />
        </ReactFlow>
      </div>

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
