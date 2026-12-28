import type { EChartsCoreOption } from "echarts/core";

import { formatBytes } from "@/lib/format";
import type { TrafficStatsResponse } from "@/lib/services/types";

interface ChartPalette {
  axisLabelColor: string;
  splitLineColor: string;
  tooltipBg: string;
  tooltipBorder: string;
  tooltipText: string;
  isDark: boolean;
}

export function getTrafficChartPalette(isDark: boolean): ChartPalette {
  return {
    isDark,
    axisLabelColor: isDark ? "#94a3b8" : "#64748b",
    splitLineColor: isDark ? "rgba(255,255,255,0.08)" : "rgba(15,23,42,0.08)",
    tooltipBg: isDark ? "rgba(15,23,42,0.92)" : "rgba(255,255,255,0.96)",
    tooltipBorder: isDark ? "rgba(255,255,255,0.12)" : "rgba(15,23,42,0.1)",
    tooltipText: isDark ? "#f1f5f9" : "#0f172a",
  };
}

export function buildRequestTrendOption(
  timeline: TrafficStatsResponse["timeline"],
  palette: ChartPalette,
): EChartsCoreOption {
  return {
    tooltip: {
      trigger: "axis",
      backgroundColor: palette.tooltipBg,
      borderColor: palette.tooltipBorder,
      textStyle: { color: palette.tooltipText, fontSize: 12 },
    },
    legend: {
      top: 0,
      right: 0,
      textStyle: { color: palette.axisLabelColor, fontSize: 11 },
      itemWidth: 10,
      itemHeight: 10,
    },
    grid: { left: 42, right: 16, top: 32, bottom: timeline.length > 18 ? 44 : 26 },
    xAxis: {
      type: "category",
      data: timeline.map((t) => t.bucket),
      axisLine: { lineStyle: { color: palette.splitLineColor } },
      axisLabel: { color: palette.axisLabelColor, fontSize: 10 },
    },
    yAxis: {
      type: "value",
      minInterval: 1,
      splitLine: { lineStyle: { color: palette.splitLineColor } },
      axisLabel: { color: palette.axisLabelColor, fontSize: 10 },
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
}

export function buildThroughputLatencyOption(
  timeline: TrafficStatsResponse["timeline"],
  palette: ChartPalette,
): EChartsCoreOption {
  return {
    tooltip: {
      trigger: "axis",
      backgroundColor: palette.tooltipBg,
      borderColor: palette.tooltipBorder,
      textStyle: { color: palette.tooltipText, fontSize: 12 },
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
      textStyle: { color: palette.axisLabelColor, fontSize: 11 },
      itemWidth: 10,
      itemHeight: 10,
    },
    grid: { left: 54, right: 48, top: 32, bottom: 26 },
    xAxis: {
      type: "category",
      data: timeline.map((t) => t.bucket),
      axisLine: { lineStyle: { color: palette.splitLineColor } },
      axisLabel: { color: palette.axisLabelColor, fontSize: 10 },
    },
    yAxis: [
      {
        type: "value",
        splitLine: { lineStyle: { color: palette.splitLineColor } },
        axisLabel: {
          color: palette.axisLabelColor,
          fontSize: 10,
          formatter: (v: number) => formatBytes(v),
        },
      },
      {
        type: "value",
        splitLine: { show: false },
        axisLabel: {
          color: palette.axisLabelColor,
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
}

export function buildStatusDonutOption(
  breakdown: TrafficStatsResponse["statusBreakdown"],
  palette: ChartPalette,
): EChartsCoreOption {
  const colorMap: Record<string, string> = {
    "2xx": "#10b981",
    "3xx": "#0ea5e9",
    "4xx": "#f59e0b",
    "5xx": "#f43f5e",
    Other: "#94a3b8",
  };
  const items = breakdown.map((s) => ({
    name: s.group,
    value: s.count,
    itemStyle: { color: colorMap[s.group] ?? "#94a3b8" },
  }));
  return {
    tooltip: {
      trigger: "item",
      backgroundColor: palette.tooltipBg,
      borderColor: palette.tooltipBorder,
      textStyle: { color: palette.tooltipText, fontSize: 12 },
      formatter: "{b}: {c} 次 ({d}%)",
    },
    legend: {
      orient: "vertical",
      right: 8,
      top: "middle",
      textStyle: { color: palette.axisLabelColor, fontSize: 11 },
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
          borderColor: palette.isDark ? "#0f172a" : "#ffffff",
          borderWidth: 2,
        },
        label: { show: false },
        data: items,
      },
    ],
  };
}

export function buildTopServicesBarOption(
  topServices: TrafficStatsResponse["topServices"],
  palette: ChartPalette,
): EChartsCoreOption {
  const top = [...topServices].slice(0, 8).reverse();
  return {
    tooltip: {
      trigger: "axis",
      axisPointer: { type: "shadow" },
      backgroundColor: palette.tooltipBg,
      borderColor: palette.tooltipBorder,
      textStyle: { color: palette.tooltipText, fontSize: 12 },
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
      splitLine: { lineStyle: { color: palette.splitLineColor } },
      axisLabel: { color: palette.axisLabelColor, fontSize: 10 },
    },
    yAxis: {
      type: "category",
      data: top.map((s) =>
        s.serviceName.length > 14 ? `${s.serviceName.slice(0, 13)}…` : s.serviceName,
      ),
      axisLine: { lineStyle: { color: palette.splitLineColor } },
      axisLabel: { color: palette.axisLabelColor, fontSize: 11 },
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
}
