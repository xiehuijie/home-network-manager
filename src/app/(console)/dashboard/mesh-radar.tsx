"use client";

import type { DashboardOverview } from "@/lib/dashboard/overview";

type MeshRadarProps = {
  mesh: DashboardOverview["mesh"];
};

/**
 * 数据大屏风格的 WireGuard Mesh 拓扑雷达图：
 * - 同心雷达扫描环 + 节点环形分布 + 实时延迟（ms）标注连线 + Hub 脉冲光晕
 */
export function MeshRadar({ mesh }: MeshRadarProps) {
  const { nodes, links, clientCount } = mesh;

  if (nodes.length === 0) {
    return (
      <div className="flex h-60 flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-slate-900/12 text-center text-xs opacity-60 dark:border-white/15">
        <span>尚未配置 WireGuard 组网节点</span>
        <span className="text-[11px] opacity-75">前往「组网管理」勾选节点即可生成实时拓扑</span>
      </div>
    );
  }

  const cx = 210;
  const cy = 122;
  const radius = nodes.length === 1 ? 0 : nodes.length === 2 ? 96 : 82;

  const positioned = nodes.map((node, idx) => {
    const angle =
      nodes.length === 2
        ? idx === 0
          ? Math.PI
          : 0
        : -Math.PI / 2 + (idx * 2 * Math.PI) / nodes.length;
    return {
      ...node,
      x: cx + Math.cos(angle) * radius,
      y: cy + Math.sin(angle) * radius,
    };
  });

  const posById = new Map(positioned.map((n) => [n.hostId, n]));

  // 若尚无实测链路数据，则展示全互联规划虚线
  const edges: Array<{
    key: string;
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    ok: boolean;
    tested: boolean;
    latencyMs?: number;
  }> = [];

  if (links.length > 0) {
    for (const link of links) {
      const a = posById.get(link.fromHostId);
      const b = posById.get(link.toHostId);
      if (!a || !b) continue;
      edges.push({
        key: `${link.fromHostId}-${link.toHostId}`,
        x1: a.x,
        y1: a.y,
        x2: b.x,
        y2: b.y,
        ok: link.ok,
        tested: true,
        latencyMs: link.latencyMs,
      });
    }
  } else {
    for (let i = 0; i < positioned.length; i++) {
      for (let j = i + 1; j < positioned.length; j++) {
        edges.push({
          key: `${positioned[i].hostId}-${positioned[j].hostId}`,
          x1: positioned[i].x,
          y1: positioned[i].y,
          x2: positioned[j].x,
          y2: positioned[j].y,
          ok: true,
          tested: false,
        });
      }
    }
  }

  return (
    <div className="relative overflow-hidden rounded-2xl border border-slate-900/8 bg-gradient-to-br from-slate-950/[0.04] via-sky-500/[0.04] to-indigo-500/[0.06] dark:border-white/10 dark:from-slate-950/60 dark:via-sky-950/25 dark:to-indigo-950/30">
      <svg viewBox="0 0 420 244" className="h-60 w-full select-none">
        <defs>
          <radialGradient id="meshRadarGlow" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#0ea5e9" stopOpacity="0.18" />
            <stop offset="100%" stopColor="#0ea5e9" stopOpacity="0" />
          </radialGradient>
          <linearGradient id="meshEdgeOk" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#0ea5e9" />
            <stop offset="100%" stopColor="#10b981" />
          </linearGradient>
        </defs>

        {/* 背景雷达同心环 */}
        <circle cx={cx} cy={cy} r="108" fill="url(#meshRadarGlow)" />
        <circle
          cx={cx}
          cy={cy}
          r="102"
          fill="none"
          stroke="currentColor"
          strokeOpacity="0.08"
          strokeDasharray="3 5"
        />
        <circle
          cx={cx}
          cy={cy}
          r="64"
          fill="none"
          stroke="currentColor"
          strokeOpacity="0.08"
          strokeDasharray="3 5"
        />
        <circle cx={cx} cy={cy} r="26" fill="none" stroke="currentColor" strokeOpacity="0.07" />

        {/* 节点间隧道连线 */}
        {edges.map((e) => {
          const mx = (e.x1 + e.x2) / 2;
          const my = (e.y1 + e.y2) / 2;
          return (
            <g key={e.key}>
              <line
                x1={e.x1}
                y1={e.y1}
                x2={e.x2}
                y2={e.y2}
                stroke={e.tested ? (e.ok ? "url(#meshEdgeOk)" : "#f43f5e") : "#0ea5e9"}
                strokeWidth={e.tested ? 2.2 : 1.4}
                strokeOpacity={e.tested ? 0.85 : 0.45}
                strokeDasharray={e.tested && e.ok ? "6 4" : "4 4"}
              >
                {e.ok ? (
                  <animate
                    attributeName="stroke-dashoffset"
                    from="20"
                    to="0"
                    dur="1.8s"
                    repeatCount="indefinite"
                  />
                ) : null}
              </line>

              {e.tested ? (
                <g transform={`translate(${mx}, ${my})`}>
                  <rect
                    x="-28"
                    y="-10"
                    width="56"
                    height="20"
                    rx="10"
                    className={
                      e.ok
                        ? "fill-white/95 stroke-emerald-500/45 dark:fill-slate-900/95"
                        : "fill-white/95 stroke-rose-500/50 dark:fill-slate-900/95"
                    }
                    strokeWidth="1"
                  />
                  <text
                    textAnchor="middle"
                    dominantBaseline="central"
                    className={`font-mono text-[10px] font-semibold ${
                      e.ok
                        ? "fill-emerald-700 dark:fill-emerald-300"
                        : "fill-rose-600 dark:fill-rose-300"
                    }`}
                  >
                    {e.ok && e.latencyMs !== undefined ? `${e.latencyMs}ms` : e.ok ? "OK" : "FAIL"}
                  </text>
                </g>
              ) : null}
            </g>
          );
        })}

        {/* 节点圆点与标签 */}
        {positioned.map((node) => (
          <g key={node.hostId} transform={`translate(${node.x}, ${node.y})`}>
            {node.isHub ? (
              <circle r="22" fill="none" stroke="#10b981" strokeWidth="1.5" strokeOpacity="0.45">
                <animate attributeName="r" values="16;26;16" dur="2.6s" repeatCount="indefinite" />
                <animate
                  attributeName="stroke-opacity"
                  values="0.65;0.05;0.65"
                  dur="2.6s"
                  repeatCount="indefinite"
                />
              </circle>
            ) : null}
            <circle
              r="15"
              className="fill-white/95 dark:fill-slate-900/95"
              stroke={node.isHub ? "#10b981" : "#0ea5e9"}
              strokeWidth="2.2"
            />
            <circle r="5" fill={node.ready ? (node.isHub ? "#10b981" : "#0ea5e9") : "#f59e0b"} />
            <text
              y="28"
              textAnchor="middle"
              className="fill-slate-800 text-[11px] font-semibold dark:fill-slate-100"
            >
              {node.name}
              {node.isHub ? " · Hub" : ""}
            </text>
            <text
              y="40"
              textAnchor="middle"
              className="fill-slate-500 font-mono text-[9.5px] dark:fill-slate-400"
            >
              {node.wireguardIp}
            </text>
          </g>
        ))}
      </svg>

      {/* 左上角网段徽标与右下角漫游客户端数 */}
      <div className="pointer-events-none absolute top-2.5 left-3 flex items-center gap-2 font-mono text-[10px] opacity-65">
        <span>{mesh.interfaceName}</span>
        <span>·</span>
        <span>{mesh.meshCidr}</span>
      </div>
      <div className="pointer-events-none absolute right-3 bottom-2.5 rounded-full bg-white/75 px-2.5 py-0.5 font-mono text-[10px] font-medium backdrop-blur-sm dark:bg-slate-900/75">
        漫游终端 {clientCount}
      </div>
    </div>
  );
}
