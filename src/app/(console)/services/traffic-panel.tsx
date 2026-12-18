"use client";

import { GlassButton, GlassCard, GlassTabs } from "@home-network/liquid-glass";
import { GlassInput } from "@home-network/liquid-glass/glass-input";
import { GlassSelect } from "@home-network/liquid-glass/glass-select";
import type { EChartsCoreOption } from "echarts/core";
import { Fragment, useCallback, useEffect, useMemo, useState } from "react";

import type {
  ProxyServiceConfig,
  ServiceLogCollectSummary,
  StreamForwardConfig,
  TrafficSortBy,
  TrafficSortDir,
  TrafficStatsResponse,
  TrafficStatusGroupFilter,
} from "@/lib/services/types";

import { EChartsBox, useIsDarkMode } from "../components/echarts-box";

function formatBytes(bytes: number): string {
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

type TrafficPanelProps = {
  proxies: ProxyServiceConfig[];
  streams: StreamForwardConfig[];
  hasTargetHosts: boolean;
};

export function TrafficPanel({ proxies, streams, hasTargetHosts }: TrafficPanelProps) {
  const isDark = useIsDarkMode();

  const [rangeHours, setRangeHours] = useState("24");
  const [serviceId, setServiceId] = useState("__all__");
  const [search, setSearch] = useState("");
  const [logKind, setLogKind] = useState<"http" | "stream">("http");
  const [statusGroup, setStatusGroup] = useState<TrafficStatusGroupFilter>("all");
  const [sortBy, setSortBy] = useState<TrafficSortBy>("ts");
  const [sortDir, setSortDir] = useState<TrafficSortDir>("desc");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [expandedRowId, setExpandedRowId] = useState<string | null>(null);

  const [stats, setStats] = useState<TrafficStatsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [collecting, setCollecting] = useState(false);
  const [collectNotice, setCollectNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // 筛选条件变化时重置到第 1 页
  useEffect(() => {
    setPage(1);
    setExpandedRowId(null);
  }, [rangeHours, serviceId, search, statusGroup, logKind, pageSize]);

  const loadStats = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        rangeHours,
        page: String(page),
        pageSize: String(pageSize),
        statusGroup,
        sortBy,
        sortDir,
      });
      if (serviceId !== "__all__") params.set("serviceId", serviceId);
      if (search.trim()) params.set("search", search.trim());

      const res = await fetch(`/api/services/traffic?${params.toString()}`);
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        stats?: TrafficStatsResponse;
        error?: string;
      } | null;

      if (!res.ok || !data?.ok || !data.stats) {
        setError(data?.error ?? "加载流量统计失败。");
        return;
      }
      setStats(data.stats);
    } catch {
      setError("查询流量统计时发生网络错误。");
    } finally {
      setLoading(false);
    }
  }, [rangeHours, search, serviceId, page, pageSize, statusGroup, sortBy, sortDir]);

  useEffect(() => {
    void loadStats();
  }, [loadStats]);

  const handleCollectLogs = async () => {
    setCollecting(true);
    setError(null);
    setCollectNotice(null);
    try {
      const res = await fetch("/api/services/traffic", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          rangeHours: Number(rangeHours) || 24,
          serviceId: serviceId !== "__all__" ? serviceId : undefined,
          search: search.trim() || undefined,
          statusGroup,
          sortBy,
          sortDir,
          page: 1,
          pageSize,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        collect?: ServiceLogCollectSummary;
        stats?: TrafficStatsResponse;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok) {
        setError(data?.error ?? "采集网关日志失败。");
        return;
      }
      setPage(1);
      if (data.stats) setStats(data.stats);
      if (data.collect) {
        const errTip =
          data.collect.errors.length > 0 ? `（部分失败：${data.collect.errors.join("；")}）` : "";
        setCollectNotice(
          `已增量写入 SQLite：HTTP ${data.collect.insertedHttp} 条，Stream ${data.collect.insertedStream} 条${errTip}`,
        );
      }
    } catch {
      setError("采集日志时发生网络错误。");
    } finally {
      setCollecting(false);
    }
  };

  const toggleSort = (field: TrafficSortBy) => {
    if (sortBy === field) {
      setSortDir((d) => (d === "desc" ? "asc" : "desc"));
    } else {
      setSortBy(field);
      setSortDir("desc");
    }
    setPage(1);
  };

  const serviceOptions = useMemo(
    () => [
      { value: "__all__", label: "全部服务" },
      ...proxies.map((p) => ({ value: p.id, label: `[HTTP] ${p.name}` })),
      ...streams.map((s) => ({ value: s.id, label: `[Stream] ${s.name}` })),
    ],
    [proxies, streams],
  );

  // ==================== ECharts 图表配置 ====================
  const axisLabelColor = isDark ? "#94a3b8" : "#64748b";
  const splitLineColor = isDark ? "rgba(255,255,255,0.08)" : "rgba(15,23,42,0.08)";
  const tooltipBg = isDark ? "rgba(15,23,42,0.92)" : "rgba(255,255,255,0.96)";
  const tooltipBorder = isDark ? "rgba(255,255,255,0.12)" : "rgba(15,23,42,0.1)";
  const tooltipText = isDark ? "#f1f5f9" : "#0f172a";

  // 1. 请求量 & 错误趋势图
  const requestTrendOption = useMemo<EChartsCoreOption>(() => {
    const timeline = stats?.timeline ?? [];
    return {
      tooltip: {
        trigger: "axis",
        backgroundColor: tooltipBg,
        borderColor: tooltipBorder,
        textStyle: { color: tooltipText, fontSize: 12 },
      },
      legend: {
        top: 0,
        right: 0,
        textStyle: { color: axisLabelColor, fontSize: 11 },
        itemWidth: 10,
        itemHeight: 10,
      },
      grid: { left: 42, right: 16, top: 32, bottom: timeline.length > 18 ? 44 : 26 },
      xAxis: {
        type: "category",
        data: timeline.map((t) => t.bucket),
        axisLine: { lineStyle: { color: splitLineColor } },
        axisLabel: { color: axisLabelColor, fontSize: 10 },
      },
      yAxis: {
        type: "value",
        minInterval: 1,
        splitLine: { lineStyle: { color: splitLineColor } },
        axisLabel: { color: axisLabelColor, fontSize: 10 },
      },
      dataZoom:
        timeline.length > 18
          ? [{ type: "inside" }, { type: "slider", height: 14, bottom: 4 }]
          : undefined,
      series: [
        {
          name: "总请求数",
          type: "line",
          smooth: true,
          symbolSize: 5,
          itemStyle: { color: "#0284c7" },
          lineStyle: { width: 2 },
          areaStyle: {
            color: {
              type: "linear",
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: "rgba(2,132,199,0.32)" },
                { offset: 1, color: "rgba(2,132,199,0.02)" },
              ],
            },
          },
          data: timeline.map((t) => t.requests),
        },
        {
          name: "4xx/5xx 错误",
          type: "bar",
          barMaxWidth: 14,
          itemStyle: { color: "#f43f5e", borderRadius: [4, 4, 0, 0] },
          data: timeline.map((t) => t.errors),
        },
      ],
    };
  }, [stats?.timeline, axisLabelColor, splitLineColor, tooltipBg, tooltipBorder, tooltipText]);

  // 2. 流量吞吐与平均耗时趋势图
  const throughputLatencyOption = useMemo<EChartsCoreOption>(() => {
    const timeline = stats?.timeline ?? [];
    return {
      tooltip: {
        trigger: "axis",
        backgroundColor: tooltipBg,
        borderColor: tooltipBorder,
        textStyle: { color: tooltipText, fontSize: 12 },
        formatter: (params: unknown) => {
          const items = Array.isArray(params) ? params : [];
          if (items.length === 0) return "";
          const first = items[0] as { axisValueLabel?: string };
          const lines = [
            `<div style="font-weight:600;margin-bottom:4px">${first.axisValueLabel ?? ""}</div>`,
          ];
          for (const raw of items) {
            const p = raw as { marker?: string; seriesName?: string; value?: number };
            const formatted =
              p.seriesName === "流量吞吐"
                ? formatBytes(Number(p.value ?? 0))
                : `${Number(p.value ?? 0).toFixed(1)} ms`;
            lines.push(`<div>${p.marker ?? ""}${p.seriesName}: <b>${formatted}</b></div>`);
          }
          return lines.join("");
        },
      },
      legend: {
        top: 0,
        right: 0,
        textStyle: { color: axisLabelColor, fontSize: 11 },
        itemWidth: 10,
        itemHeight: 10,
      },
      grid: { left: 54, right: 48, top: 32, bottom: 26 },
      xAxis: {
        type: "category",
        data: timeline.map((t) => t.bucket),
        axisLine: { lineStyle: { color: splitLineColor } },
        axisLabel: { color: axisLabelColor, fontSize: 10 },
      },
      yAxis: [
        {
          type: "value",
          splitLine: { lineStyle: { color: splitLineColor } },
          axisLabel: {
            color: axisLabelColor,
            fontSize: 10,
            formatter: (v: number) => formatBytes(v),
          },
        },
        {
          type: "value",
          splitLine: { show: false },
          axisLabel: {
            color: axisLabelColor,
            fontSize: 10,
            formatter: (v: number) => `${v}ms`,
          },
        },
      ],
      series: [
        {
          name: "流量吞吐",
          type: "line",
          smooth: true,
          yAxisIndex: 0,
          symbolSize: 4,
          itemStyle: { color: "#10b981" },
          areaStyle: {
            color: {
              type: "linear",
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: "rgba(16,185,129,0.28)" },
                { offset: 1, color: "rgba(16,185,129,0.02)" },
              ],
            },
          },
          data: timeline.map((t) => t.bytes),
        },
        {
          name: "平均耗时",
          type: "line",
          smooth: true,
          yAxisIndex: 1,
          symbolSize: 4,
          itemStyle: { color: "#f59e0b" },
          lineStyle: { width: 2, type: "dashed" },
          data: timeline.map((t) => Number(t.avgLatencyMs.toFixed(1))),
        },
      ],
    };
  }, [stats?.timeline, axisLabelColor, splitLineColor, tooltipBg, tooltipBorder, tooltipText]);

  // 3. 状态码分布环形图
  const statusDonutOption = useMemo<EChartsCoreOption>(() => {
    const colorMap: Record<string, string> = {
      "2xx": "#10b981",
      "3xx": "#0ea5e9",
      "4xx": "#f59e0b",
      "5xx": "#f43f5e",
      Other: "#94a3b8",
    };
    const items = (stats?.statusBreakdown ?? []).map((s) => ({
      name: s.group,
      value: s.count,
      itemStyle: { color: colorMap[s.group] ?? "#94a3b8" },
    }));
    return {
      tooltip: {
        trigger: "item",
        backgroundColor: tooltipBg,
        borderColor: tooltipBorder,
        textStyle: { color: tooltipText, fontSize: 12 },
        formatter: "{b}: {c} 次 ({d}%)",
      },
      legend: {
        orient: "vertical",
        right: 8,
        top: "middle",
        textStyle: { color: axisLabelColor, fontSize: 11 },
      },
      series: [
        {
          name: "响应状态码",
          type: "pie",
          radius: ["48%", "74%"],
          center: ["36%", "50%"],
          avoidLabelOverlap: true,
          itemStyle: {
            borderRadius: 6,
            borderColor: isDark ? "#0f172a" : "#ffffff",
            borderWidth: 2,
          },
          label: { show: false },
          data: items,
        },
      ],
    };
  }, [stats?.statusBreakdown, isDark, axisLabelColor, tooltipBg, tooltipBorder, tooltipText]);

  // 4. Top 服务请求对比横向柱状图
  const topServicesBarOption = useMemo<EChartsCoreOption>(() => {
    const top = [...(stats?.topServices ?? [])].slice(0, 8).reverse();
    return {
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "shadow" },
        backgroundColor: tooltipBg,
        borderColor: tooltipBorder,
        textStyle: { color: tooltipText, fontSize: 12 },
        formatter: (params: unknown) => {
          const items = Array.isArray(params) ? params : [];
          const p = items[0] as { dataIndex?: number } | undefined;
          const item = p?.dataIndex !== undefined ? top[p.dataIndex] : undefined;
          if (!item) return "";
          return `<div style="font-weight:600">${item.serviceName}</div>
            <div>请求数: <b>${item.requests.toLocaleString()}</b></div>
            <div>流量: <b>${formatBytes(item.bytes)}</b></div>
            <div>平均耗时: <b>${item.avgLatencyMs.toFixed(1)} ms</b></div>`;
        },
      },
      grid: { left: 96, right: 24, top: 10, bottom: 22 },
      xAxis: {
        type: "value",
        minInterval: 1,
        splitLine: { lineStyle: { color: splitLineColor } },
        axisLabel: { color: axisLabelColor, fontSize: 10 },
      },
      yAxis: {
        type: "category",
        data: top.map((s) =>
          s.serviceName.length > 14 ? `${s.serviceName.slice(0, 13)}…` : s.serviceName,
        ),
        axisLine: { lineStyle: { color: splitLineColor } },
        axisLabel: { color: axisLabelColor, fontSize: 11 },
      },
      series: [
        {
          type: "bar",
          barMaxWidth: 16,
          itemStyle: { color: "#6366f1", borderRadius: [0, 6, 6, 0] },
          data: top.map((s) => s.requests),
        },
      ],
    };
  }, [stats?.topServices, axisLabelColor, splitLineColor, tooltipBg, tooltipBorder, tooltipText]);

  const totalCurrentRows =
    logKind === "http"
      ? (stats?.pagination.totalHttp ?? stats?.recentHttp.length ?? 0)
      : (stats?.pagination.totalStream ?? stats?.recentStream.length ?? 0);
  const totalPages = Math.max(1, Math.ceil(totalCurrentRows / pageSize));

  return (
    <div className="flex min-w-0 flex-col gap-5">
      {/* 筛选与采集栏 */}
      <GlassCard className="flex flex-col gap-4 p-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex flex-col gap-1.5">
              <span className="text-xs opacity-65">统计周期</span>
              <GlassTabs
                aria-label="统计时间范围"
                size="sm"
                className="h-9!"
                value={rangeHours}
                onValueChange={setRangeHours}
                options={[
                  { value: "1", label: "1 小时" },
                  { value: "6", label: "6 小时" },
                  { value: "24", label: "24 小时" },
                  { value: "168", label: "7 天" },
                  { value: "720", label: "30 天" },
                ]}
              />
            </div>

            <GlassSelect
              label="按服务筛选"
              value={serviceId}
              onValueChange={(v) => {
                if (v) setServiceId(v);
              }}
              options={serviceOptions}
              className="w-48! gap-1.5! [&>*:first-child]:text-xs! [&>*:first-child]:font-normal! [&>*:first-child]:opacity-65! [&>button]:h-9! [&>button]:px-3.5! [&>button]:text-xs!"
            />

            <div className="flex w-56 flex-col gap-1.5">
              <span className="text-xs opacity-65">检索（源 IP / URI / UA）</span>
              <GlassInput
                size="sm"
                clearable={false}
                className="h-9! w-full!"
                value={search}
                onValueChange={setSearch}
                placeholder="例如 192.168. 或 /api"
              />
            </div>
          </div>

          <div className="flex items-center gap-2">
            <GlassButton
              size="sm"
              className="h-9!"
              disabled={loading}
              onClick={() => void loadStats()}
            >
              刷新统计
            </GlassButton>
            <GlassButton
              size="sm"
              material="tinted"
              className="h-9! bg-sky-600 text-white"
              disabled={collecting || !hasTargetHosts}
              onClick={() => void handleCollectLogs()}
            >
              {collecting ? "采集中…" : "采集节点日志"}
            </GlassButton>
          </div>
        </div>

        {collectNotice ? (
          <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-2 text-xs text-emerald-800 dark:text-emerald-200">
            {collectNotice}
          </div>
        ) : null}
        {error ? (
          <div
            role="alert"
            className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2 text-xs text-rose-700 dark:text-rose-200"
          >
            {error}
          </div>
        ) : null}
      </GlassCard>

      {/* 核心指标卡 */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <GlassCard className="p-4">
          <div className="text-xs opacity-60">总请求 / 会话数</div>
          <div className="mt-1 font-mono text-2xl font-semibold">
            {(stats?.summary.totalRequests ?? 0).toLocaleString()}
          </div>
          <div className="mt-0.5 text-[11px] opacity-60">
            4xx/5xx 错误：{(stats?.summary.errorRequests ?? 0).toLocaleString()}
          </div>
        </GlassCard>
        <GlassCard className="p-4">
          <div className="text-xs opacity-60">独立源 IP</div>
          <div className="mt-1 font-mono text-2xl font-semibold">
            {(stats?.summary.uniqueIps ?? 0).toLocaleString()}
          </div>
          <div className="mt-0.5 text-[11px] opacity-60">基于本地 SQLite 聚合</div>
        </GlassCard>
        <GlassCard className="p-4">
          <div className="text-xs opacity-60">网关总流量</div>
          <div className="mt-1 font-mono text-2xl font-semibold">
            {formatBytes(
              (stats?.summary.totalBytesSent ?? 0) + (stats?.summary.totalBytesReceived ?? 0),
            )}
          </div>
          <div className="mt-0.5 font-mono text-[11px] opacity-60">
            ↓ {formatBytes(stats?.summary.totalBytesSent ?? 0)} / ↑{" "}
            {formatBytes(stats?.summary.totalBytesReceived ?? 0)}
          </div>
        </GlassCard>
        <GlassCard className="p-4">
          <div className="text-xs opacity-60">平均响应耗时</div>
          <div className="mt-1 font-mono text-2xl font-semibold">
            {stats ? `${stats.summary.avgLatencyMs.toFixed(1)} ms` : "—"}
          </div>
          <div className="mt-0.5 text-[11px] opacity-60">HTTP 端到端耗时</div>
        </GlassCard>
      </div>

      {/* 2x2 专业 ECharts 图表矩阵 */}
      <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
        <GlassCard className="flex min-w-0 flex-col gap-2 p-5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold">请求量与错误趋势</h3>
            <span className="text-xs opacity-55">
              {stats?.timeline.length ? `${stats.timeline.length} 个时间片` : "暂无数据"}
            </span>
          </div>
          {!stats || stats.timeline.length === 0 ? (
            <div className="flex h-56 items-center justify-center text-xs opacity-55">
              暂无访问记录，下发 Nginx 配置并点击「采集节点日志」后即可呈现趋势图。
            </div>
          ) : (
            <EChartsBox option={requestTrendOption} heightClassName="h-56" />
          )}
        </GlassCard>

        <GlassCard className="flex min-w-0 flex-col gap-2 p-5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold">流量吞吐与平均耗时</h3>
            <span className="text-xs opacity-55">双轴趋势</span>
          </div>
          {!stats || stats.timeline.length === 0 ? (
            <div className="flex h-56 items-center justify-center text-xs opacity-55">暂无数据</div>
          ) : (
            <EChartsBox option={throughputLatencyOption} heightClassName="h-56" />
          )}
        </GlassCard>

        <GlassCard className="flex min-w-0 flex-col gap-2 p-5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold">响应状态码分布</h3>
            <span className="text-xs opacity-55">HTTP 状态占比</span>
          </div>
          {!stats || stats.statusBreakdown.length === 0 ? (
            <div className="flex h-52 items-center justify-center text-xs opacity-55">暂无数据</div>
          ) : (
            <EChartsBox option={statusDonutOption} heightClassName="h-52" />
          )}
        </GlassCard>

        <GlassCard className="flex min-w-0 flex-col gap-2 p-5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold">Top 访问服务热度</h3>
            <span className="text-xs opacity-55">按请求数排行</span>
          </div>
          {!stats || stats.topServices.length === 0 ? (
            <div className="flex h-52 items-center justify-center text-xs opacity-55">暂无数据</div>
          ) : (
            <EChartsBox option={topServicesBarOption} heightClassName="h-52" />
          )}
        </GlassCard>
      </div>

      {/* Top 源 IP 与 Top URI 紧凑排行 */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <GlassCard className="flex flex-col gap-2.5 p-4">
          <h3 className="text-xs font-semibold opacity-75">Top 源 IP</h3>
          {!stats || stats.topClients.length === 0 ? (
            <p className="py-4 text-center text-xs opacity-50">暂无数据</p>
          ) : (
            <div className="max-h-48 divide-y divide-slate-900/8 overflow-y-auto text-xs dark:divide-white/10">
              {stats.topClients.map((c) => (
                <div key={c.clientIp} className="flex items-center justify-between gap-2 py-1.5">
                  <span className="truncate font-mono">{c.clientIp}</span>
                  <span className="shrink-0 font-mono opacity-75">
                    {c.requests} 次 · {formatBytes(c.bytes)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </GlassCard>

        <GlassCard className="flex flex-col gap-2.5 p-4">
          <h3 className="text-xs font-semibold opacity-75">Top 目标资源 (URI)</h3>
          {!stats || stats.topUris.length === 0 ? (
            <p className="py-4 text-center text-xs opacity-50">暂无数据</p>
          ) : (
            <div className="max-h-48 divide-y divide-slate-900/8 overflow-y-auto text-xs dark:divide-white/10">
              {stats.topUris.map((u) => (
                <div key={u.uri} className="flex items-center justify-between gap-2 py-1.5">
                  <span className="truncate font-mono" title={u.uri}>
                    {u.uri}
                  </span>
                  <span className="shrink-0 font-mono opacity-75">
                    {u.requests} 次 · {u.avgLatencyMs.toFixed(0)}ms
                  </span>
                </div>
              ))}
            </div>
          )}
        </GlassCard>
      </div>

      {/* 高阶分页访问明细表格 */}
      <GlassCard className="flex flex-col gap-3.5 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <GlassTabs
            aria-label="日志明细类型"
            size="sm"
            value={logKind}
            onValueChange={(v) => setLogKind(v as "http" | "stream")}
            options={[
              {
                value: "http",
                label: `HTTP 访问明细 (${stats?.pagination.totalHttp ?? 0})`,
              },
              {
                value: "stream",
                label: `端口转发明细 (${stats?.pagination.totalStream ?? 0})`,
              },
            ]}
          />

          <div className="flex flex-wrap items-center gap-2">
            {logKind === "http" ? (
              <div className="flex items-center gap-1 rounded-full border border-black/10 bg-black/[0.03] px-1.5 py-1 text-[11px] dark:border-white/12 dark:bg-white/[0.04]">
                {(["all", "2xx", "3xx", "4xx", "5xx"] as const).map((grp) => (
                  <button
                    key={grp}
                    type="button"
                    onClick={() => setStatusGroup(grp)}
                    className={`rounded-full px-2 py-0.5 font-mono transition ${
                      statusGroup === grp ? "bg-sky-600 text-white" : "opacity-70 hover:opacity-100"
                    }`}
                  >
                    {grp === "all" ? "全部状态" : grp}
                  </button>
                ))}
              </div>
            ) : null}

            <div className="flex items-center gap-1 rounded-full border border-black/10 bg-black/[0.03] px-2 py-1 text-[11px] dark:border-white/12 dark:bg-white/[0.04]">
              <span className="opacity-55">每页:</span>
              {([10, 20, 50, 100] as const).map((sz) => (
                <button
                  key={sz}
                  type="button"
                  onClick={() => setPageSize(sz)}
                  className={`rounded-full px-1.5 py-0.5 font-mono transition ${
                    pageSize === sz ? "bg-sky-600 text-white" : "opacity-70 hover:opacity-100"
                  }`}
                >
                  {sz}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* 固定高度可滚动表格（彻底不拉长整页） */}
        <div className="max-h-[28rem] overflow-auto rounded-2xl border border-slate-900/10 bg-white/50 dark:border-white/10 dark:bg-black/20">
          {logKind === "http" ? (
            <table className="w-full border-collapse text-left text-xs">
              <thead className="sticky top-0 z-10 border-b border-slate-900/10 bg-slate-100/95 text-[11px] opacity-85 backdrop-blur dark:border-white/10 dark:bg-slate-900/95">
                <tr>
                  <th className="px-3.5 py-2.5 font-medium">
                    <button
                      type="button"
                      onClick={() => toggleSort("ts")}
                      className="inline-flex items-center gap-1 hover:text-sky-600 dark:hover:text-sky-400"
                    >
                      时间 / 节点 {sortBy === "ts" ? (sortDir === "desc" ? "↓" : "↑") : ""}
                    </button>
                  </th>
                  <th className="px-3.5 py-2.5 font-medium">服务</th>
                  <th className="px-3.5 py-2.5 font-medium">源 IP</th>
                  <th className="px-3.5 py-2.5 font-medium">请求资源</th>
                  <th className="px-3.5 py-2.5 font-medium">状态</th>
                  <th className="px-3.5 py-2.5 font-medium">
                    <button
                      type="button"
                      onClick={() => toggleSort("latency")}
                      className="inline-flex items-center gap-1 hover:text-sky-600 dark:hover:text-sky-400"
                    >
                      耗时 {sortBy === "latency" ? (sortDir === "desc" ? "↓" : "↑") : ""}
                    </button>
                  </th>
                  <th className="px-3.5 py-2.5 text-right font-medium">
                    <button
                      type="button"
                      onClick={() => toggleSort("bytes")}
                      className="inline-flex items-center gap-1 hover:text-sky-600 dark:hover:text-sky-400"
                    >
                      流量 {sortBy === "bytes" ? (sortDir === "desc" ? "↓" : "↑") : ""}
                    </button>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-900/6 dark:divide-white/6">
                {(stats?.recentHttp ?? []).map((row) => {
                  const rowKey = String(row.id ?? `${row.ts}-${row.clientIp}-${row.uri}`);
                  const isExpanded = expandedRowId === rowKey;
                  return (
                    <Fragment key={rowKey}>
                      <tr
                        onClick={() => setExpandedRowId(isExpanded ? null : rowKey)}
                        className="cursor-pointer transition hover:bg-black/[0.03] dark:hover:bg-white/[0.04]"
                      >
                        <td className="px-3.5 py-2 whitespace-nowrap">
                          <div className="font-mono text-[11px]">
                            {new Date(row.ts).toLocaleString("zh-CN", {
                              month: "2-digit",
                              day: "2-digit",
                              hour: "2-digit",
                              minute: "2-digit",
                              second: "2-digit",
                              hour12: false,
                            })}
                          </div>
                          <div className="text-[10.5px] opacity-55">{row.hostName}</div>
                        </td>
                        <td
                          className="max-w-32 truncate px-3.5 py-2 font-medium"
                          title={row.serviceName}
                        >
                          {row.serviceName}
                        </td>
                        <td className="px-3.5 py-2 font-mono text-[11px] whitespace-nowrap">
                          {row.clientIp}
                        </td>
                        <td className="max-w-xs px-3.5 py-2">
                          <div
                            className="truncate font-mono text-[11px]"
                            title={`${row.method} ${row.uri}`}
                          >
                            <span className="font-semibold text-sky-600 dark:text-sky-400">
                              {row.method}
                            </span>{" "}
                            {row.uri}
                          </div>
                        </td>
                        <td className="px-3.5 py-2">
                          <span
                            className={`inline-flex rounded-md px-1.5 py-0.5 font-mono text-[11px] font-semibold ${
                              row.status >= 500
                                ? "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                                : row.status >= 400
                                  ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                                  : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                            }`}
                          >
                            {row.status}
                          </span>
                        </td>
                        <td className="px-3.5 py-2 font-mono text-[11px] whitespace-nowrap opacity-80">
                          {row.requestTimeMs.toFixed(1)} ms
                        </td>
                        <td className="px-3.5 py-2 text-right font-mono text-[11px] whitespace-nowrap opacity-80">
                          {formatBytes(row.bytesSent)}
                        </td>
                      </tr>
                      {isExpanded ? (
                        <tr className="bg-black/[0.025] dark:bg-white/[0.03]">
                          <td colSpan={7} className="px-4 py-3 text-[11px]">
                            <div className="grid grid-cols-1 gap-1.5 font-mono sm:grid-cols-2">
                              <div className="sm:col-span-2 break-all">
                                <span className="opacity-55">完整请求：</span>
                                {row.method} {row.domain}
                                {row.uri}
                              </div>
                              <div className="sm:col-span-2 break-all">
                                <span className="opacity-55">User-Agent：</span>
                                {row.userAgent || "—"}
                              </div>
                              <div className="break-all">
                                <span className="opacity-55">Referer：</span>
                                {row.referer || "—"}
                              </div>
                              <div>
                                <span className="opacity-55">上游耗时 / 流量：</span>
                                {row.upstreamTimeMs.toFixed(1)} ms · ↑
                                {formatBytes(row.requestLength)} / ↓{formatBytes(row.bytesSent)}
                              </div>
                            </div>
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })}
                {!loading && (stats?.recentHttp.length ?? 0) === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-10 text-center opacity-55">
                      当前筛选条件下暂无 HTTP 访问日志。
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          ) : (
            <table className="w-full border-collapse text-left text-xs">
              <thead className="sticky top-0 z-10 border-b border-slate-900/10 bg-slate-100/95 text-[11px] opacity-85 backdrop-blur dark:border-white/10 dark:bg-slate-900/95">
                <tr>
                  <th className="px-3.5 py-2.5 font-medium">时间 / 节点</th>
                  <th className="px-3.5 py-2.5 font-medium">服务</th>
                  <th className="px-3.5 py-2.5 font-medium">协议</th>
                  <th className="px-3.5 py-2.5 font-medium">源 IP → 上游地址</th>
                  <th className="px-3.5 py-2.5 font-medium">会话时长</th>
                  <th className="px-3.5 py-2.5 text-right font-medium">下行 / 上行流量</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-900/6 dark:divide-white/6">
                {(stats?.recentStream ?? []).map((row) => (
                  <tr
                    key={row.id ?? `${row.ts}-${row.clientIp}`}
                    className="hover:bg-black/[0.025] dark:hover:bg-white/[0.03]"
                  >
                    <td className="px-3.5 py-2 whitespace-nowrap">
                      <div className="font-mono text-[11px]">
                        {new Date(row.ts).toLocaleString("zh-CN", {
                          month: "2-digit",
                          day: "2-digit",
                          hour: "2-digit",
                          minute: "2-digit",
                          second: "2-digit",
                          hour12: false,
                        })}
                      </div>
                      <div className="text-[10.5px] opacity-55">{row.hostName}</div>
                    </td>
                    <td className="px-3.5 py-2 font-medium">{row.serviceName}</td>
                    <td className="px-3.5 py-2">
                      <span className="rounded bg-slate-900/6 px-1.5 py-0.5 font-mono text-[10px] uppercase dark:bg-white/10">
                        {row.protocol}
                      </span>
                    </td>
                    <td className="px-3.5 py-2 font-mono text-[11px]">
                      {row.clientIp} → {row.upstreamAddr}
                    </td>
                    <td className="px-3.5 py-2 font-mono text-[11px] opacity-80">
                      {row.sessionTimeMs.toFixed(0)} ms
                    </td>
                    <td className="px-3.5 py-2 text-right font-mono text-[11px] opacity-80">
                      ↓{formatBytes(row.bytesSent)} / ↑{formatBytes(row.bytesReceived)}
                    </td>
                  </tr>
                ))}
                {!loading && (stats?.recentStream.length ?? 0) === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-10 text-center opacity-55">
                      当前筛选条件下暂无端口转发会话日志。
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          )}
        </div>

        {/* 分页控制栏 */}
        <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
          <span className="opacity-65">
            共 <span className="font-mono font-semibold">{totalCurrentRows.toLocaleString()}</span>{" "}
            条记录 · 第 <span className="font-mono font-semibold">{page}</span> / {totalPages} 页
            {logKind === "http" ? "（点击任意行可展开完整请求详情）" : ""}
          </span>

          <div className="flex items-center gap-1.5">
            <GlassButton size="sm" disabled={page <= 1 || loading} onClick={() => setPage(1)}>
              首页
            </GlassButton>
            <GlassButton
              size="sm"
              disabled={page <= 1 || loading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              上一页
            </GlassButton>
            <GlassButton
              size="sm"
              disabled={page >= totalPages || loading}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            >
              下一页
            </GlassButton>
            <GlassButton
              size="sm"
              disabled={page >= totalPages || loading}
              onClick={() => setPage(totalPages)}
            >
              末页
            </GlassButton>
          </div>
        </div>
      </GlassCard>
    </div>
  );
}
