"use client";

import type { ReactNode } from "react";

import { formatBytesShort } from "@/lib/format";
import type {
  TopologyClientNodeData,
  TopologyEdge,
  TopologyNode,
  TopologySiteNodeData,
  TopologyStatus,
} from "@/lib/mesh/topology-model";

import {
  EDGE_KIND_LABEL,
  EDGE_STATUS_COLORS,
  EDGE_STATUS_LABEL,
  EDGE_STATUS_PILL_CLASS,
} from "./types";

type TopologyDetailPanelProps = {
  className?: string;
  selectedEdge: TopologyEdge | null;
  focusedNode: TopologyNode | null;
  edgeEndpoints?: { source: string; target: string } | null;
};

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-2 py-1">
      <span className="shrink-0 text-[11px] opacity-55">{label}</span>
      <span className="min-w-0 text-right font-mono text-[11px] break-all">{children}</span>
    </div>
  );
}

function StatusPill({ status }: { status: TopologyStatus }) {
  return (
    <span
      className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-medium ${EDGE_STATUS_PILL_CLASS[status]}`}
    >
      {EDGE_STATUS_LABEL[status]}
    </span>
  );
}

function EdgeDetail({
  edge,
  endpoints,
}: {
  edge: TopologyEdge;
  endpoints?: { source: string; target: string } | null;
}) {
  const detailLines = edge.tooltip.split("\n").filter(Boolean);
  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold">链路详情</span>
        <StatusPill status={edge.status} />
      </div>
      {endpoints ? (
        <p className="mt-1 font-mono text-[11px] break-all opacity-75">
          {endpoints.source} → {endpoints.target}
        </p>
      ) : null}
      <div className="mt-1.5 divide-y divide-slate-900/8 dark:divide-white/10">
        <Row label="类型">{EDGE_KIND_LABEL[edge.kind]}</Row>
        <Row label="延迟">
          {edge.latencyMs !== undefined ? `${edge.latencyMs.toFixed(1)} ms` : "—"}
        </Row>
        <Row label="累计流量">
          ↓{formatBytesShort(edge.rxBytes ?? 0)} / ↑{formatBytesShort(edge.txBytes ?? 0)}
        </Row>
      </div>
      {detailLines.length > 0 ? (
        <div className="mt-2 space-y-1 rounded-xl bg-slate-900/[0.035] p-2 text-[10.5px] leading-relaxed dark:bg-white/[0.05]">
          {detailLines.map((line, idx) => (
            <p key={`${idx}-${line}`} className="font-mono break-all opacity-80">
              {line}
            </p>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function SiteDetail({ data }: { data: TopologySiteNodeData }) {
  const activeLabel =
    data.active === true ? "运行中" : data.active === false ? "未运行 / 异常" : "未知（未测试）";
  return (
    <div>
      <div className="flex items-center gap-2">
        <span className="text-xs font-semibold">{data.name}</span>
        {data.isHub ? (
          <span className="rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
            Hub
          </span>
        ) : (
          <span className="rounded-full bg-sky-500/12 px-1.5 py-0.5 text-[10px] font-medium text-sky-700 dark:text-sky-300">
            站点
          </span>
        )}
      </div>
      <div className="mt-1.5 divide-y divide-slate-900/8 dark:divide-white/10">
        <Row label="运行状态">{activeLabel}</Row>
        <Row label="隧道地址">{data.wgAddress}</Row>
        <Row label="局域网">{data.lanCidr || "—"}</Row>
        <Row label="公网 Endpoint">{data.endpoint || "—"}</Row>
        <Row label="接口">
          {data.interfaceName}
          {data.listenPort ? ` :${data.listenPort}` : ""}
        </Row>
        {data.roamingInterfaceName ? (
          <Row label="漫游接口">
            {data.roamingInterfaceName}
            {data.roamingListenPort ? ` :${data.roamingListenPort}` : ""} ·{" "}
            {data.roamingActive ? "运行中" : "异常"}
          </Row>
        ) : null}
        <Row label="累计流量">
          ↓{formatBytesShort(data.totalRx)} / ↑{formatBytesShort(data.totalTx)}
        </Row>
      </div>
      {data.error ? (
        <p className="mt-2 text-[10.5px] break-all text-rose-600 dark:text-rose-300">
          {data.error}
        </p>
      ) : null}
    </div>
  );
}

function ClientDetail({ data }: { data: TopologyClientNodeData }) {
  return (
    <div>
      <div className="flex items-center gap-2">
        <span className="text-xs font-semibold">{data.name}</span>
        <span
          className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
            data.linkMode === "direct"
              ? "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300"
              : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
          }`}
        >
          {data.linkMode === "direct" ? `直连 ${data.totalNodeCount} 个节点` : "经 Hub 转发"}
        </span>
      </div>
      <div className="mt-1.5 divide-y divide-slate-900/8 dark:divide-white/10">
        <Row label="隧道 IP">{data.wgAddress}/32</Row>
        <Row label="路由模式">{data.routeMode === "all" ? "全局代理" : "仅回连大内网"}</Row>
        <Row label="连通状态">
          {data.reachable ? "可达" : data.handshakeOnline ? "仅握手活跃" : "离线 / 未接入"}
        </Row>
        <Row label="最近握手">{data.handshakeText}</Row>
        <Row label="累计流量">
          ↓{formatBytesShort(data.rxBytes)} / ↑{formatBytesShort(data.txBytes)}
        </Row>
        {data.endpoint ? <Row label="对端公网">{data.endpoint}</Row> : null}
      </div>
      {data.stale ? (
        <p className="mt-2 text-[10.5px] text-amber-600 dark:text-amber-400">
          该客户端在最近一次测试后发生过变更，请重新测试。
        </p>
      ) : null}
      <div className="mt-2.5">
        <p className="text-[11px] font-medium opacity-60">各节点链路</p>
        <div className="mt-1 space-y-1">
          {data.nodeLatencies.map((nl) => {
            const hasTraffic = (nl.rxBytes ?? 0) > 0 || (nl.txBytes ?? 0) > 0;
            return (
              <div
                key={nl.fromHostId}
                className="flex items-center justify-between gap-2 rounded-lg bg-slate-900/[0.035] px-2 py-1 text-[10.5px] dark:bg-white/[0.05]"
              >
                <span className="truncate opacity-75">
                  {nl.fromName}
                  {nl.isHub ? " (Hub)" : ""}
                </span>
                <span
                  className={`shrink-0 font-mono ${
                    nl.ok
                      ? "text-emerald-600 dark:text-emerald-300"
                      : nl.handshakeOnline
                        ? "text-amber-600 dark:text-amber-400"
                        : "opacity-55"
                  }`}
                  title={nl.error ?? (nl.packetLoss ? `丢包率: ${nl.packetLoss}` : undefined)}
                >
                  {nl.ok
                    ? nl.latencyMs !== undefined
                      ? `${nl.latencyMs.toFixed(1)} ms`
                      : "连通"
                    : nl.handshakeOnline
                      ? "已握手 · 禁Ping"
                      : "离线"}
                  {hasTraffic
                    ? ` · ↓${formatBytesShort(nl.rxBytes ?? 0)} ↑${formatBytesShort(nl.txBytes ?? 0)}`
                    : ""}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function Legend() {
  const items: TopologyStatus[] = ["ok", "degraded", "error", "idle", "testing"];
  return (
    <div className="text-[11px] leading-relaxed">
      <p className="font-semibold opacity-75">图例</p>
      <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1">
        {items.map((status) => (
          <span key={status} className="flex items-center gap-1">
            <span
              className="inline-block size-2 rounded-full"
              style={{ backgroundColor: EDGE_STATUS_COLORS[status] }}
            />
            {EDGE_STATUS_LABEL[status]}
          </span>
        ))}
      </div>
      <ul className="mt-2 list-disc space-y-0.5 pl-4 opacity-65">
        <li>站点互联：细虚线（可开关），其余链路为实线</li>
        <li>流动圆点：表示链路活跃（正常 / 测速中）</li>
        <li>点击节点聚焦其全部链路，点击连线查看链路详情</li>
      </ul>
    </div>
  );
}

export function TopologyDetailPanel({
  className,
  selectedEdge,
  focusedNode,
  edgeEndpoints,
}: TopologyDetailPanelProps) {
  return (
    <aside
      className={`flex max-h-[min(62vh,42rem)] flex-col overflow-y-auto rounded-2xl border border-slate-900/10 bg-white/55 p-3 text-slate-900 dark:border-white/10 dark:bg-white/[0.03] dark:text-slate-100 ${className ?? ""}`}
    >
      {selectedEdge ? (
        <EdgeDetail edge={selectedEdge} endpoints={edgeEndpoints} />
      ) : focusedNode ? (
        focusedNode.kind === "site" ? (
          <SiteDetail data={focusedNode.data} />
        ) : (
          <ClientDetail data={focusedNode.data} />
        )
      ) : (
        <Legend />
      )}
    </aside>
  );
}
