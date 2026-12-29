"use client";

import type { EChartsCoreOption } from "echarts/core";
import { GlassButton } from "@home-network/liquid-glass";
import { ConsoleCard } from "../components/console-card";
import { NumberTicker } from "@home-network/magic-ui/number-ticker";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";

import type { DashboardOverview } from "@/lib/dashboard/overview";
import { formatBytes, formatBytesShort, formatUptime } from "@/lib/format";

import { EChartsBox, useIsDarkMode } from "../components/echarts-box";
import { useTerminalDesktop } from "../terminal-desktop-context";
import { MeshRadar } from "./mesh-radar";

function getUsageBarColor(pct?: number): string {
  if (pct === undefined) return "bg-slate-400/50";
  if (pct >= 85) return "bg-gradient-to-r from-rose-500 to-orange-500";
  if (pct >= 70) return "bg-gradient-to-r from-amber-500 to-yellow-400";
  return "bg-gradient-to-r from-sky-500 to-cyan-400";
}

const STATUS_COLORS: Record<string, string> = {
  "2xx": "#10b981",
  "3xx": "#0ea5e9",
  "4xx": "#f59e0b",
  "5xx": "#f43f5e",
  Other: "#94a3b8",
};

function HealthRing({ score, level }: { score: number; level: DashboardOverview["healthLevel"] }) {
  const r = 34;
  const circumference = 2 * Math.PI * r;
  const dashOffset = circumference * (1 - Math.max(0, Math.min(100, score)) / 100);
  const strokeColor =
    level === "nominal" ? "#10b981" : level === "degraded" ? "#f59e0b" : "#f43f5e";

  return (
    <div className="relative flex size-22 shrink-0 items-center justify-center">
      <svg viewBox="0 0 84 84" className="size-full -rotate-90">
        <circle
          cx="42"
          cy="42"
          r={r}
          fill="none"
          stroke="currentColor"
          strokeOpacity="0.1"
          strokeWidth="7"
        />
        <circle
          cx="42"
          cy="42"
          r={r}
          fill="none"
          stroke={strokeColor}
          strokeWidth="7"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          className="transition-all duration-700"
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="font-mono text-xl font-bold tracking-tight">
          <NumberTicker value={score} />
        </span>
        <span className="text-[9px] font-medium tracking-wider uppercase opacity-55">Health</span>
      </div>
    </div>
  );
}

export function DashboardView() {
  const router = useRouter();
  const { openHostTerminal, openServicePreview } = useTerminalDesktop();

  const [overview, setOverview] = useState<DashboardOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshingNodes, setRefreshingNodes] = useState(false);
  const [collectingLogs, setCollectingLogs] = useState(false);
  const [clockText, setClockText] = useState(() =>
    new Date().toLocaleTimeString("zh-CN", { hour12: false }),
  );
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadOverview = useCallback(async () => {
    try {
      const res = await fetch("/api/dashboard/overview");
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        overview?: DashboardOverview;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.overview) {
        setError(data?.error ?? "加载仪表盘数据失败。");
        return;
      }
      setOverview(data.overview);
      setError(null);
    } catch {
      setError("请求仪表盘概览接口失败。");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
    const poll = setInterval(() => {
      void loadOverview();
    }, 30_000);
    return () => clearInterval(poll);
  }, [loadOverview]);

  useEffect(() => {
    const timer = setInterval(() => {
      setClockText(new Date().toLocaleTimeString("zh-CN", { hour12: false }));
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const handleRefreshAllNodes = async () => {
    setRefreshingNodes(true);
    setNotice(null);
    try {
      await fetch("/api/ssh/hosts/refresh", { method: "POST" });
      await loadOverview();
      setNotice("已完成全部 SSH 节点遥测刷新。");
    } finally {
      setRefreshingNodes(false);
    }
  };

  const handleCollectTraffic = async () => {
    setCollectingLogs(true);
    setNotice(null);
    try {
      const res = await fetch("/api/services/traffic", { method: "POST" });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        collect?: { insertedHttp: number; insertedStream: number };
      } | null;
      await loadOverview();
      if (data?.ok && data.collect) {
        setNotice(
          `网关日志采集完成：新增 HTTP ${data.collect.insertedHttp} 条、Stream ${data.collect.insertedStream} 条。`,
        );
      }
    } finally {
      setCollectingLogs(false);
    }
  };

  const chartTimeline = useMemo(() => {
    const raw = overview?.services.traffic24h.timeline ?? [];
    if (raw.length === 0) return [];
    return raw.map((item) => ({
      ...item,
      label: item.bucket.slice(11, 16) || item.bucket,
    }));
  }, [overview?.services.traffic24h.timeline]);

  const isDark = useIsDarkMode();
  const statusPieData = useMemo(
    () => (overview?.services.traffic24h.statusBreakdown ?? []).filter((s) => s.count > 0),
    [overview?.services.traffic24h.statusBreakdown],
  );

  const trendChartOption = useMemo<EChartsCoreOption>(() => {
    const axisColor = isDark ? "rgba(226,232,240,0.55)" : "rgba(30,41,59,0.55)";
    const splitColor = isDark ? "rgba(148,163,184,0.12)" : "rgba(15,23,42,0.08)";
    return {
      grid: { top: 12, right: 12, bottom: 22, left: 34 },
      tooltip: {
        trigger: "axis",
        backgroundColor: "rgba(15,23,42,0.9)",
        borderColor: "rgba(148,163,184,0.25)",
        textStyle: { color: "#f8fafc", fontSize: 11 },
      },
      xAxis: {
        type: "category",
        boundaryGap: false,
        data: chartTimeline.map((item) => item.label),
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: axisColor, fontSize: 10 },
      },
      yAxis: {
        type: "value",
        minInterval: 1,
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { lineStyle: { color: splitColor } },
        axisLabel: { color: axisColor, fontSize: 10 },
      },
      series: [
        {
          name: "请求数",
          type: "line",
          smooth: true,
          showSymbol: false,
          data: chartTimeline.map((item) => item.requests),
          lineStyle: { color: "#0ea5e9", width: 2.2 },
          itemStyle: { color: "#0ea5e9" },
          areaStyle: {
            color: {
              type: "linear",
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: "rgba(14,165,233,0.42)" },
                { offset: 1, color: "rgba(99,102,241,0.02)" },
              ],
            },
          },
        },
        {
          name: "4xx/5xx",
          type: "line",
          smooth: true,
          showSymbol: false,
          data: chartTimeline.map((item) => item.errors),
          lineStyle: { color: "#f43f5e", width: 1.6 },
          itemStyle: { color: "#f43f5e" },
          areaStyle: {
            color: {
              type: "linear",
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: "rgba(244,63,94,0.35)" },
                { offset: 1, color: "rgba(244,63,94,0.02)" },
              ],
            },
          },
        },
      ],
    };
  }, [chartTimeline, isDark]);

  const statusPieOption = useMemo<EChartsCoreOption>(
    () => ({
      tooltip: {
        trigger: "item",
        backgroundColor: "rgba(15,23,42,0.9)",
        borderColor: "rgba(148,163,184,0.25)",
        textStyle: { color: "#f8fafc", fontSize: 11 },
      },
      series: [
        {
          type: "pie",
          radius: ["56%", "88%"],
          padAngle: 3,
          label: { show: false },
          emphasis: { scale: true, scaleSize: 3 },
          data: statusPieData.map((entry) => ({
            name: entry.group,
            value: entry.count,
            itemStyle: { color: STATUS_COLORS[entry.group] ?? "#94a3b8" },
          })),
        },
      ],
    }),
    [statusPieData],
  );

  if (loading && !overview) {
    return (
      <div className="flex flex-col gap-5">
        <div className="h-32 animate-pulse rounded-[28px] bg-white/50 dark:bg-white/10" />
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div
              key={i}
              className="h-28 animate-pulse rounded-[28px] bg-white/50 dark:bg-white/10"
            />
          ))}
        </div>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="h-72 animate-pulse rounded-[28px] bg-white/50 lg:col-span-7 dark:bg-white/10" />
          <div className="h-72 animate-pulse rounded-[28px] bg-white/50 lg:col-span-5 dark:bg-white/10" />
        </div>
      </div>
    );
  }

  const data = overview;
  const activeServicesCount =
    (data?.services.enabledProxies ?? 0) + (data?.services.enabledStreams ?? 0);

  return (
    <div className="flex flex-col gap-5">
      {/* 1. 指挥中心 Hero Banner（实时健康评分环） */}
      <ConsoleCard className="relative overflow-hidden p-5">
        <div className="relative z-10 flex flex-wrap items-center justify-between gap-5">
          <div className="flex items-center gap-4">
            <HealthRing score={data?.healthScore ?? 100} level={data?.healthLevel ?? "nominal"} />
            <div>
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="text-xl font-bold tracking-tight">家庭网络态势总览</h1>
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-mono text-[10.5px] font-semibold tracking-wider uppercase ${
                    data?.healthLevel === "nominal"
                      ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                      : data?.healthLevel === "degraded"
                        ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                        : "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                  }`}
                >
                  <span
                    className={`size-1.5 rounded-full ${
                      data?.healthLevel === "nominal"
                        ? "animate-pulse bg-emerald-500"
                        : data?.healthLevel === "degraded"
                          ? "bg-amber-500"
                          : "animate-ping bg-rose-500"
                    }`}
                  />
                  {data?.healthLevel === "nominal"
                    ? "All Systems Nominal"
                    : data?.healthLevel === "degraded"
                      ? "Attention Needed"
                      : "Degraded"}
                </span>
              </div>

              <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs opacity-65">
                <span className="font-mono">{clockText}</span>
                <span>
                  节点 {data?.nodes.online ?? 0}/{data?.nodes.total ?? 0} 在线
                </span>
                <span>
                  平均内存 {data?.nodes.avgMemoryPercent ?? 0}% · 磁盘{" "}
                  {data?.nodes.avgDiskPercent ?? 0}%
                </span>
                {data && data.nodes.totalUpgradablePackages > 0 ? (
                  <button
                    type="button"
                    onClick={() => router.push("/packages")}
                    className="font-medium text-amber-600 underline-offset-2 hover:underline dark:text-amber-300"
                  >
                    {data.nodes.totalUpgradablePackages} 个系统包可更新
                  </button>
                ) : null}
              </div>

              {data && data.alerts.length > 0 ? (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {data.alerts.map((a, idx) => (
                    <span
                      key={`${a.module}-${idx}`}
                      className={`rounded-lg px-2 py-0.5 text-[11px] font-medium ${
                        a.level === "error"
                          ? "bg-rose-500/14 text-rose-700 dark:text-rose-300"
                          : "bg-amber-500/14 text-amber-700 dark:text-amber-300"
                      }`}
                    >
                      [{a.module}] {a.message}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <GlassButton
              size="sm"
              disabled={refreshingNodes}
              onClick={() => void handleRefreshAllNodes()}
            >
              {refreshingNodes ? "刷新节点中…" : "刷新全部节点"}
            </GlassButton>
            <GlassButton
              size="sm"
              disabled={collectingLogs || (data?.services.targetNodeCount ?? 0) === 0}
              onClick={() => void handleCollectTraffic()}
            >
              {collectingLogs ? "采集日志中…" : "采集网关日志"}
            </GlassButton>
          </div>
        </div>
      </ConsoleCard>

      {error ? (
        <div
          role="alert"
          className="rounded-2xl border border-rose-500/30 bg-rose-500/12 px-4 py-2.5 text-xs font-medium text-rose-700 dark:text-rose-200"
        >
          {error}
        </div>
      ) : null}
      {notice ? (
        <div className="flex items-center justify-between rounded-2xl border border-emerald-500/30 bg-emerald-500/12 px-4 py-2.5 text-xs font-medium text-emerald-800 dark:text-emerald-200">
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="opacity-70 hover:opacity-100"
          >
            关闭
          </button>
        </div>
      ) : null}

      {/* 2. 四大核心动态 KPI 卡片 */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <ConsoleCard
          className="group cursor-pointer p-4 transition hover:-translate-y-0.5"
          onClick={() => router.push("/ssh")}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium opacity-60">在线节点 / 总计</span>
            <span className="inline-flex size-2 rounded-full bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.75)]" />
          </div>
          <div className="mt-2 flex items-baseline gap-1.5 font-mono">
            <span className="text-3xl font-bold text-sky-600 dark:text-sky-400">
              <NumberTicker value={data?.nodes.online ?? 0} />
            </span>
            <span className="text-sm opacity-50">/ {data?.nodes.total ?? 0}</span>
          </div>
          <div className="mt-2.5 flex items-center gap-3 text-[11px] opacity-65">
            <span>内存均值 {data?.nodes.avgMemoryPercent ?? 0}%</span>
            <span>·</span>
            <span>磁盘均值 {data?.nodes.avgDiskPercent ?? 0}%</span>
          </div>
        </ConsoleCard>

        <ConsoleCard
          className="group cursor-pointer p-4 transition hover:-translate-y-0.5"
          onClick={() => router.push("/mesh")}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium opacity-60">WireGuard 组网</span>
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                data?.mesh.lastTestOverallOk === true
                  ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                  : data?.mesh.lastTestOverallOk === false
                    ? "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                    : "bg-slate-900/8 opacity-65 dark:bg-white/10"
              }`}
            >
              {data?.mesh.lastTestOverallOk === true
                ? "全网互通"
                : data?.mesh.lastTestOverallOk === false
                  ? "链路异常"
                  : "待测试"}
            </span>
          </div>
          <div className="mt-2 flex items-baseline gap-2 font-mono">
            <span className="text-3xl font-bold text-indigo-600 dark:text-indigo-400">
              <NumberTicker value={data?.mesh.nodeCount ?? 0} />
            </span>
            <span className="text-xs opacity-60">节点 · {data?.mesh.clientCount ?? 0} 漫游端</span>
          </div>
          <div className="mt-2.5 truncate font-mono text-[11px] opacity-65">
            {data?.mesh.meshCidr ?? "—"}
            {data?.mesh.hubNodeName ? ` · Hub: ${data.mesh.hubNodeName}` : ""}
          </div>
        </ConsoleCard>

        <ConsoleCard
          className="group cursor-pointer p-4 transition hover:-translate-y-0.5"
          onClick={() => router.push("/services")}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium opacity-60">内网服务与 SSL</span>
            <span className="font-mono text-[10px] opacity-60">
              {data?.services.readyNodeCount ?? 0}/{data?.services.targetNodeCount ?? 0} 网关就绪
            </span>
          </div>
          <div className="mt-2 flex items-baseline gap-2 font-mono">
            <span className="text-3xl font-bold text-emerald-600 dark:text-emerald-400">
              <NumberTicker value={activeServicesCount} />
            </span>
            <span className="text-xs opacity-60">
              {data?.services.enabledProxies ?? 0} 反代 / {data?.services.enabledStreams ?? 0} 转发
            </span>
          </div>
          <div className="mt-2.5 flex items-center gap-2 text-[11px] opacity-65">
            <span>
              有效证书 {data?.services.validCerts ?? 0}/{data?.services.totalCerts ?? 0}
            </span>
            {(data?.services.expiringCerts.length ?? 0) > 0 ? (
              <span className="font-medium text-amber-600 dark:text-amber-300">
                · {data?.services.expiringCerts.length} 张临期
              </span>
            ) : null}
          </div>
        </ConsoleCard>

        <ConsoleCard
          className="group cursor-pointer p-4 transition hover:-translate-y-0.5"
          onClick={() => router.push("/services")}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium opacity-60">24h 网关流量</span>
            <span className="font-mono text-[10px] opacity-60">
              均延 {data?.services.traffic24h.avgLatencyMs ?? 0}ms
            </span>
          </div>
          <div className="mt-2 flex items-baseline gap-2 font-mono">
            <span className="text-3xl font-bold text-cyan-600 dark:text-cyan-400">
              <NumberTicker value={data?.services.traffic24h.totalRequests ?? 0} />
            </span>
            <span className="text-xs opacity-60">请求</span>
          </div>
          <div className="mt-2.5 flex items-center gap-2 font-mono text-[11px] opacity-65">
            <span>{formatBytes(data?.services.traffic24h.totalBytesSent ?? 0)}</span>
            <span>·</span>
            <span>{data?.services.traffic24h.uniqueIps ?? 0} 独立 IP</span>
          </div>
        </ConsoleCard>
      </div>

      {/* 3. 中部数据大屏：左 24h 流量趋势 + 状态分布，右 WireGuard 组网实时拓扑雷达 */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <ConsoleCard className="flex flex-col gap-4 p-5 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold">24 小时网关流量态势</h2>
              <p className="text-[11px] opacity-60">
                汇总全部 Nginx 网关节点结构化访问日志（本地 SQLite）
              </p>
            </div>
            <GlassButton size="sm" onClick={() => router.push("/services")}>
              详细分析
            </GlassButton>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
            {/* 趋势面积图 */}
            <div className="h-56 md:col-span-8">
              {chartTimeline.length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center gap-1.5 rounded-2xl border border-dashed border-slate-900/12 text-xs opacity-60 dark:border-white/15">
                  <span>过去 24 小时暂无网关流量记录</span>
                  <span className="text-[11px] opacity-75">
                    下发服务配置后点击顶部「采集网关日志」即可呈现趋势图
                  </span>
                </div>
              ) : (
                <EChartsBox option={trendChartOption} heightClassName="h-56" />
              )}
            </div>

            {/* 状态码环形图 + 热门服务 */}
            <div className="flex flex-col justify-between gap-3 md:col-span-4">
              <div className="flex h-32 items-center justify-center rounded-2xl border border-slate-900/8 bg-white/40 p-2 dark:border-white/10 dark:bg-white/[0.03]">
                {statusPieData.length === 0 ? (
                  <span className="text-[11px] opacity-50">暂无状态码分布</span>
                ) : (
                  <div className="flex w-full items-center gap-2">
                    <div className="h-24 w-24 shrink-0">
                      <EChartsBox option={statusPieOption} heightClassName="h-24" />
                    </div>
                    <div className="flex min-w-0 flex-1 flex-col gap-1 text-[11px]">
                      {statusPieData.map((s) => (
                        <div key={s.group} className="flex items-center justify-between gap-1">
                          <span className="flex items-center gap-1.5">
                            <span
                              className="size-2 rounded-full"
                              style={{ backgroundColor: STATUS_COLORS[s.group] ?? "#94a3b8" }}
                            />
                            <span className="font-mono">{s.group}</span>
                          </span>
                          <span className="font-mono font-medium">{s.count}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div className="space-y-1.5 rounded-2xl border border-slate-900/8 bg-white/40 p-3 dark:border-white/10 dark:bg-white/[0.03]">
                <div className="text-[11px] font-semibold opacity-65">热门服务 Top 3</div>
                {(data?.services.traffic24h.topServices ?? []).length === 0 ? (
                  <p className="text-[11px] opacity-45">暂无数据</p>
                ) : (
                  (data?.services.traffic24h.topServices ?? []).slice(0, 3).map((s) => (
                    <div
                      key={s.serviceId}
                      className="flex items-center justify-between gap-2 text-[11px]"
                    >
                      <span className="truncate font-medium">{s.serviceName}</span>
                      <span className="shrink-0 font-mono opacity-70">{s.requests}</span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </ConsoleCard>

        <ConsoleCard className="flex flex-col gap-3 p-5 lg:col-span-5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold">WireGuard Mesh 拓扑</h2>
              <p className="text-[11px] opacity-60">多站点透明互联与漫游 Hub 实时状态</p>
            </div>
            <GlassButton size="sm" onClick={() => router.push("/mesh")}>
              管理组网
            </GlassButton>
          </div>
          {data ? <MeshRadar mesh={data.mesh} /> : null}
        </ConsoleCard>
      </div>

      {/* 4. 底部矩阵：左 节点资源监控矩阵，右 透明代理 + 内网服务速览 */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* 节点资源监控矩阵 */}
        <ConsoleCard className="flex flex-col gap-4 p-5 lg:col-span-7">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold">
                主机节点遥测矩阵 ({data?.nodes.online ?? 0}/{data?.nodes.total ?? 0})
              </h2>
              <p className="text-[11px] opacity-60">
                实时在线状态、内存/磁盘负载与一键多路终端接入
              </p>
            </div>
            <GlassButton size="sm" onClick={() => router.push("/ssh")}>
              节点管理
            </GlassButton>
          </div>

          {(data?.nodes.items.length ?? 0) === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-900/12 p-8 text-center text-xs opacity-60 dark:border-white/15">
              尚未纳管任何主机，前往「主机管理」添加第一台家庭服务器。
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {data?.nodes.items.map((node) => (
                <div
                  key={node.id}
                  className="flex flex-col justify-between gap-3 rounded-2xl border border-slate-900/10 bg-white/50 p-3.5 transition hover:border-sky-500/40 dark:border-white/10 dark:bg-white/[0.04]"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className={`size-2 shrink-0 rounded-full ${
                            node.status === "online"
                              ? "bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.75)]"
                              : node.status === "connecting"
                                ? "animate-pulse bg-amber-500"
                                : "bg-rose-500"
                          }`}
                        />
                        <span className="truncate text-sm font-semibold">{node.name}</span>
                      </div>
                      <GlassButton
                        size="sm"
                        className="h-7! px-2.5! text-[11px]!"
                        onClick={() => void openHostTerminal(node.hostPublic)}
                      >
                        终端
                      </GlassButton>
                    </div>

                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] opacity-60">
                      <span>{node.host}</span>
                      {node.uptimeSeconds ? (
                        <span>· 运行 {formatUptime(node.uptimeSeconds)}</span>
                      ) : null}
                      {node.loadAvg1m ? <span>· Load {node.loadAvg1m}</span> : null}
                    </div>
                    {node.osVersion ? (
                      <p className="mt-0.5 truncate text-[11px] opacity-55" title={node.osVersion}>
                        {node.osVersion}
                      </p>
                    ) : null}
                  </div>

                  {/* 内存与磁盘负载条 */}
                  <div className="space-y-2">
                    <div>
                      <div className="mb-1 flex justify-between font-mono text-[10.5px]">
                        <span className="opacity-60">内存</span>
                        <span>
                          {node.memoryPercent !== undefined
                            ? `${node.memoryPercent}% (${node.memoryUsedMb}/${node.memoryTotalMb} MB)`
                            : "—"}
                        </span>
                      </div>
                      <div className="h-1.5 overflow-hidden rounded-full bg-slate-900/8 dark:bg-white/10">
                        <div
                          className={`h-full rounded-full transition-all duration-500 ${getUsageBarColor(node.memoryPercent)}`}
                          style={{ width: `${node.memoryPercent ?? 0}%` }}
                        />
                      </div>
                    </div>

                    <div>
                      <div className="mb-1 flex justify-between font-mono text-[10.5px]">
                        <span className="opacity-60">根分区磁盘</span>
                        <span>
                          {node.diskPercent !== undefined
                            ? `${node.diskPercent}% (${node.diskUsedGb}/${node.diskTotalGb} GB)`
                            : "—"}
                        </span>
                      </div>
                      <div className="h-1.5 overflow-hidden rounded-full bg-slate-900/8 dark:bg-white/10">
                        <div
                          className={`h-full rounded-full transition-all duration-500 ${getUsageBarColor(node.diskPercent)}`}
                          style={{ width: `${node.diskPercent ?? 0}%` }}
                        />
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-900/8 pt-2 text-[11px] opacity-65 dark:border-white/10">
                    <span>
                      受管软件 {node.runningSoftwareCount}/{node.installedSoftwareCount} 运行中
                    </span>
                    {node.systemUpgradableCount > 0 ? (
                      <span className="font-medium text-amber-600 dark:text-amber-300">
                        {node.systemUpgradableCount} 可升级
                      </span>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          )}
        </ConsoleCard>

        {/* 右侧：透明代理 (Mihomo) + 内网服务速览 */}
        <div className="flex flex-col gap-5 lg:col-span-5">
          {/* 透明代理卡 */}
          <ConsoleCard className="relative flex flex-col gap-3 overflow-hidden p-5">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-semibold">透明代理 (Mihomo)</h2>
                  <span className="rounded-md bg-sky-500/12 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-sky-700 dark:text-sky-300">
                    {data?.proxy.mode ?? "rule"}
                  </span>
                </div>
                <p className="mt-0.5 text-[11px] opacity-60">
                  {data?.proxy.tunEnabled ? "TUN 接管" : "TUN 关闭"} ·{" "}
                  {data?.proxy.dnsEnabled ? `DNS ${data.proxy.dnsEnhancedMode}` : "DNS 关闭"} ·{" "}
                  {data?.proxy.enabledSubscriptions ?? 0} 个活跃订阅
                </p>
              </div>
              <GlassButton size="sm" onClick={() => router.push("/proxy")}>
                配置
              </GlassButton>
            </div>

            {(data?.proxy.nodes.length ?? 0) === 0 ? (
              <p className="rounded-xl border border-dashed border-slate-900/12 py-4 text-center text-xs opacity-55 dark:border-white/15">
                尚未勾选透明代理节点
              </p>
            ) : (
              <div className="space-y-2">
                {data?.proxy.nodes.map((pn) => (
                  <div
                    key={pn.hostId}
                    className="flex items-center justify-between gap-2 rounded-xl border border-slate-900/8 bg-white/50 px-3 py-2 dark:border-white/10 dark:bg-white/[0.04]"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span
                          className={`size-2 rounded-full ${
                            pn.serviceActive
                              ? "bg-emerald-500 shadow-[0_0_6px_rgba(16,185,129,0.7)]"
                              : "bg-slate-400"
                          }`}
                        />
                        <span className="truncate text-xs font-semibold">{pn.hostName}</span>
                        {pn.mihomoVersion ? (
                          <span className="font-mono text-[10px] opacity-55">
                            {pn.mihomoVersion}
                          </span>
                        ) : null}
                      </div>
                      <p className="mt-0.5 truncate text-[10.5px] opacity-60">{pn.message}</p>
                    </div>
                    <GlassButton
                      size="sm"
                      material="tinted"
                      className="h-7! shrink-0 bg-sky-600 px-2.5! text-[11px]! text-white"
                      onClick={() => {
                        openServicePreview({
                          title: `Mihomo 可视化面板 · ${pn.hostName}`,
                          subtitle: data.proxy.secret
                            ? `Node 后端 SSH 隧道同域转发 · 127.0.0.1:${data.proxy.controllerPort}/ui/ · Secret: ${data.proxy.secret}`
                            : `Node 后端 SSH 隧道同域转发 · 127.0.0.1:${data.proxy.controllerPort}/ui/`,
                          lanServiceOriginKey: `software:${pn.hostId}:mihomo`,
                          lanServiceName: `Mihomo 可视化面板 · ${pn.hostName}`,
                          mode: "ssh",
                          hostId: pn.hostId,
                          targetHost: "127.0.0.1",
                          targetPort: data.proxy.controllerPort,
                          scheme: "http",
                          initialPath: "/ui/",
                        });
                      }}
                    >
                      面板
                    </GlassButton>
                  </div>
                ))}
              </div>
            )}
          </ConsoleCard>

          {/* 内网服务与证书速览卡 */}
          <ConsoleCard className="flex flex-col gap-3 p-5">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold">内网服务入口速览</h2>
                <p className="text-[11px] opacity-60">
                  反向代理 {data?.services.enabledProxies ?? 0}/{data?.services.totalProxies ?? 0} ·
                  端口转发 {data?.services.enabledStreams ?? 0}/{data?.services.totalStreams ?? 0}
                </p>
              </div>
              <GlassButton size="sm" onClick={() => router.push("/services")}>
                全部服务
              </GlassButton>
            </div>

            {(data?.services.proxiesPreview.length ?? 0) === 0 &&
            (data?.services.streamsPreview.length ?? 0) === 0 ? (
              <p className="rounded-xl border border-dashed border-slate-900/12 py-4 text-center text-xs opacity-55 dark:border-white/15">
                暂无内网反向代理或端口转发规则
              </p>
            ) : (
              <div className="space-y-1.5">
                {data?.services.proxiesPreview.map((p) => (
                  <div
                    key={p.id}
                    className="flex items-center justify-between gap-2 rounded-xl border border-slate-900/8 bg-white/45 px-3 py-2 text-xs dark:border-white/10 dark:bg-white/[0.03]"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`size-1.5 rounded-full ${p.enabled ? "bg-emerald-500" : "bg-slate-400"}`}
                        />
                        <span className="truncate font-medium">{p.name}</span>
                        {p.sslEnabled ? (
                          <span className="rounded bg-emerald-500/15 px-1 font-mono text-[9.5px] font-semibold text-emerald-700 dark:text-emerald-300">
                            HTTPS
                          </span>
                        ) : null}
                      </div>
                      <div className="truncate font-mono text-[10.5px] opacity-55">
                        {p.domain}:{p.listenPort} → {p.upstream}
                      </div>
                    </div>
                  </div>
                ))}

                {data?.services.streamsPreview.map((s) => (
                  <div
                    key={s.id}
                    className="flex items-center justify-between gap-2 rounded-xl border border-slate-900/8 bg-white/45 px-3 py-2 text-xs dark:border-white/10 dark:bg-white/[0.03]"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`size-1.5 rounded-full ${s.enabled ? "bg-sky-500" : "bg-slate-400"}`}
                        />
                        <span className="truncate font-medium">{s.name}</span>
                        <span className="rounded bg-sky-500/12 px-1 font-mono text-[9.5px] font-semibold text-sky-700 dark:text-sky-300">
                          {s.protocol}
                        </span>
                      </div>
                      <div className="truncate font-mono text-[10.5px] opacity-55">
                        :{s.listenPort} → {s.upstream}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {(data?.services.expiringCerts.length ?? 0) > 0 ? (
              <div className="rounded-xl border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-200">
                临期证书提醒：
                {data?.services.expiringCerts
                  .map((c) => `${c.primaryDomain}（剩 ${c.daysLeft} 天）`)
                  .join("、")}
              </div>
            ) : null}
          </ConsoleCard>
        </div>
      </div>

      {/* 5. 路由管理（iKuai）速览：仅当后端 overview 携带 routers 字段时渲染 */}
      {data?.routers ? (
        <ConsoleCard className="flex flex-col gap-4 p-5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold">
                路由管理速览 ({data.routers.online}/{data.routers.total} 在线)
              </h2>
              <p className="text-[11px] opacity-60">iKuai 主路由器实时状态 · 在线终端与 WAN 出口</p>
            </div>
            <GlassButton size="sm" onClick={() => router.push("/router")}>
              路由器管理
            </GlassButton>
          </div>

          {data.routers.items.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-900/12 p-8 text-center text-xs opacity-60 dark:border-white/15">
              尚未纳管任何路由器，前往「路由管理」添加第一台 iKuai 路由器。
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {data.routers.items.map((r) => (
                <div
                  key={r.id}
                  className="flex flex-col justify-between gap-2 rounded-2xl border border-slate-900/10 bg-white/50 p-3.5 transition hover:border-sky-500/40 dark:border-white/10 dark:bg-white/[0.04]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className={`size-2 shrink-0 rounded-full ${
                          r.status === "online"
                            ? "bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.75)]"
                            : r.status === "connecting"
                              ? "animate-pulse bg-amber-500"
                              : "bg-rose-500"
                        }`}
                      />
                      <span className="truncate text-sm font-semibold">{r.name}</span>
                      {r.version ? (
                        <span className="shrink-0 font-mono text-[10px] opacity-55">
                          {r.version}
                        </span>
                      ) : null}
                    </div>
                    <span
                      className={`shrink-0 rounded-full px-2 py-0.5 font-mono text-[10px] font-medium ${
                        r.status === "online"
                          ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                          : r.status === "connecting"
                            ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                            : "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                      }`}
                    >
                      {r.status === "online"
                        ? "ONLINE"
                        : r.status === "connecting"
                          ? "SYNC"
                          : r.status === "unknown"
                            ? "未采集"
                            : "OFFLINE"}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] opacity-60">
                    <span className="truncate">{r.baseUrl}</span>
                    {r.wanIp ? <span>· WAN {r.wanIp}</span> : null}
                    {r.uptimeSeconds ? <span>· 运行 {formatUptime(r.uptimeSeconds)}</span> : null}
                    {r.onlineClientCount !== undefined ? (
                      <span>· {r.onlineClientCount} 台在线终端</span>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-900/8 pt-1.5 font-mono text-[11px] opacity-65 dark:border-white/10">
                    <span>
                      ↓ {formatBytesShort(r.downBps)}/s · ↑ {formatBytesShort(r.upBps)}/s
                    </span>
                    {r.error && r.status !== "online" ? (
                      <span
                        className="max-w-[55%] truncate text-rose-600 dark:text-rose-300"
                        title={r.error}
                      >
                        {r.error}
                      </span>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          )}
        </ConsoleCard>
      ) : null}

      {/* 通用服务预览弹窗（从仪表盘一键打开 Mihomo 面板） */}
    </div>
  );
}
