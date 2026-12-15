"use client";

import { GlassButton, GlassCard, GlassTabs } from "@home-network/liquid-glass";
import { GlassInput } from "@home-network/liquid-glass/glass-input";
import { GlassSelect } from "@home-network/liquid-glass/glass-select";
import { useCallback, useEffect, useMemo, useState } from "react";

import type {
  ProxyServiceConfig,
  ServiceLogCollectSummary,
  StreamForwardConfig,
  TrafficStatsResponse,
} from "@/lib/services/types";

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
  const [rangeHours, setRangeHours] = useState("24");
  const [serviceId, setServiceId] = useState("__all__");
  const [search, setSearch] = useState("");
  const [logKind, setLogKind] = useState<"http" | "stream">("http");

  const [stats, setStats] = useState<TrafficStatsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [collecting, setCollecting] = useState(false);
  const [collectNotice, setCollectNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadStats = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ rangeHours });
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
  }, [rangeHours, search, serviceId]);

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

  const serviceOptions = useMemo(
    () => [
      { value: "__all__", label: "全部服务" },
      ...proxies.map((p) => ({ value: p.id, label: `[HTTP] ${p.name}` })),
      ...streams.map((s) => ({ value: s.id, label: `[Stream] ${s.name}` })),
    ],
    [proxies, streams],
  );

  const maxTimelineReq = useMemo(
    () => Math.max(1, ...(stats?.timeline ?? []).map((t) => t.requests)),
    [stats?.timeline],
  );

  return (
    <div className="flex flex-col gap-5">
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
              className="w-48! gap-1.5! [&>*:first-child]:text-xs! [&>*:first-child]:font-normal! [&>*:first-child]:opacity-65! [&_[data-glass-host]]:h-9! [&_[data-glass-host]]:px-3.5! [&_[data-glass-host]]:text-xs!"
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

      {/* 趋势图 + 状态码分布 */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[2fr_1fr]">
        <GlassCard className="flex flex-col gap-3 p-5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold">请求趋势</h3>
            <span className="text-xs opacity-55">
              {stats?.timeline.length ? `${stats.timeline.length} 个时间片` : "暂无数据"}
            </span>
          </div>

          {!stats || stats.timeline.length === 0 ? (
            <div className="flex h-36 items-center justify-center text-xs opacity-55">
              暂无访问记录，下发 Nginx 配置并点击「采集节点日志」后即可呈现趋势图。
            </div>
          ) : (
            <div className="flex h-40 items-end gap-1.5 pt-4">
              {stats.timeline.map((point) => {
                const heightPct = Math.max(6, Math.round((point.requests / maxTimelineReq) * 100));
                return (
                  <div
                    key={point.bucket}
                    className="group flex min-w-0 flex-1 flex-col items-center gap-1"
                    title={`${point.bucket}\n请求: ${point.requests} (错误 ${point.errors})\n流量: ${formatBytes(point.bytes)}`}
                  >
                    <div className="flex h-28 w-full items-end justify-center">
                      <div
                        className="w-full max-w-8 rounded-t-md bg-sky-500/75 transition group-hover:bg-sky-500"
                        style={{ height: `${heightPct}%` }}
                      />
                    </div>
                    <span className="w-full truncate text-center font-mono text-[10px] opacity-55">
                      {point.bucket}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </GlassCard>

        <GlassCard className="flex flex-col gap-3 p-5">
          <h3 className="text-sm font-semibold">响应状态分布</h3>
          {!stats || stats.statusBreakdown.length === 0 ? (
            <div className="flex h-36 items-center justify-center text-xs opacity-55">暂无数据</div>
          ) : (
            <div className="space-y-2.5 pt-1">
              {stats.statusBreakdown.map((item) => {
                const total = Math.max(1, stats.summary.totalRequests);
                const pct = Math.round((item.count / total) * 100);
                const barColor =
                  item.group === "2xx"
                    ? "bg-emerald-500"
                    : item.group === "3xx"
                      ? "bg-sky-500"
                      : item.group === "4xx"
                        ? "bg-amber-500"
                        : "bg-rose-500";
                return (
                  <div key={item.group} className="space-y-1 text-xs">
                    <div className="flex items-center justify-between font-mono">
                      <span className="font-semibold">{item.group}</span>
                      <span className="opacity-70">
                        {item.count.toLocaleString()} ({pct}%)
                      </span>
                    </div>
                    <div className="h-2 overflow-hidden rounded-full bg-slate-900/8 dark:bg-white/10">
                      <div
                        className={`h-full rounded-full ${barColor}`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </GlassCard>
      </div>

      {/* Top 排行（服务 / 源 IP / 目标资源） */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <GlassCard className="flex flex-col gap-2.5 p-4">
          <h3 className="text-xs font-semibold opacity-75">Top 访问服务</h3>
          {!stats || stats.topServices.length === 0 ? (
            <p className="py-4 text-center text-xs opacity-50">暂无数据</p>
          ) : (
            <div className="divide-y divide-slate-900/8 text-xs dark:divide-white/10">
              {stats.topServices.map((s) => (
                <div key={s.serviceId} className="flex items-center justify-between gap-2 py-1.5">
                  <span className="truncate font-medium">{s.serviceName}</span>
                  <span className="shrink-0 font-mono opacity-75">
                    {s.requests} 次 · {formatBytes(s.bytes)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </GlassCard>

        <GlassCard className="flex flex-col gap-2.5 p-4">
          <h3 className="text-xs font-semibold opacity-75">Top 源 IP</h3>
          {!stats || stats.topClients.length === 0 ? (
            <p className="py-4 text-center text-xs opacity-50">暂无数据</p>
          ) : (
            <div className="divide-y divide-slate-900/8 text-xs dark:divide-white/10">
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
            <div className="divide-y divide-slate-900/8 text-xs dark:divide-white/10">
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

      {/* 最近访问日志明细（HTTP / Stream 切换） */}
      <GlassCard className="flex flex-col gap-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <GlassTabs
            aria-label="日志明细类型"
            size="sm"
            value={logKind}
            onValueChange={(v) => setLogKind(v as "http" | "stream")}
            options={[
              { value: "http", label: `HTTP 访问明细 (${stats?.recentHttp.length ?? 0})` },
              { value: "stream", label: `端口转发明细 (${stats?.recentStream.length ?? 0})` },
            ]}
          />
        </div>

        {logKind === "http" ? (
          !stats || stats.recentHttp.length === 0 ? (
            <p className="py-6 text-center text-xs opacity-55">
              当前筛选条件下暂无 HTTP 访问日志。
            </p>
          ) : (
            <div className="divide-y divide-slate-900/8 overflow-hidden rounded-2xl border border-slate-900/10 bg-white/45 text-xs dark:divide-white/10 dark:border-white/10 dark:bg-white/[0.03]">
              <div className="hidden grid-cols-[7.5rem_7rem_7.5rem_minmax(0,1.6fr)_4rem_4.5rem_4.5rem] items-center gap-3 bg-slate-900/[0.03] px-3.5 py-2 font-medium opacity-65 lg:grid dark:bg-white/[0.04]">
                <div>时间 / 节点</div>
                <div>服务</div>
                <div>源 IP</div>
                <div>请求资源 &amp; UA</div>
                <div>状态</div>
                <div>耗时</div>
                <div className="text-right">流量</div>
              </div>
              {stats.recentHttp.map((row) => (
                <div
                  key={row.id ?? `${row.ts}-${row.clientIp}-${row.uri}`}
                  className="grid grid-cols-1 items-center gap-2 px-3.5 py-2.5 lg:grid-cols-[7.5rem_7rem_7.5rem_minmax(0,1.6fr)_4rem_4.5rem_4.5rem] lg:gap-3"
                >
                  <div className="min-w-0">
                    <div className="font-mono text-[11px]">
                      {new Date(row.ts).toLocaleTimeString("zh-CN")}
                    </div>
                    <div className="truncate text-[10.5px] opacity-55">{row.hostName}</div>
                  </div>
                  <div className="truncate font-medium" title={row.serviceName}>
                    {row.serviceName}
                  </div>
                  <div className="truncate font-mono text-[11px]">{row.clientIp}</div>
                  <div className="min-w-0">
                    <div
                      className="truncate font-mono text-[11px]"
                      title={`${row.method} ${row.uri}`}
                    >
                      <span className="font-semibold text-sky-600 dark:text-sky-400">
                        {row.method}
                      </span>{" "}
                      {row.uri}
                    </div>
                    <div className="truncate text-[10.5px] opacity-55" title={row.userAgent}>
                      {row.userAgent || "—"}
                    </div>
                  </div>
                  <div>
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
                  </div>
                  <div className="font-mono text-[11px] opacity-75">
                    {row.requestTimeMs.toFixed(1)}ms
                  </div>
                  <div className="text-right font-mono text-[11px] opacity-75">
                    {formatBytes(row.bytesSent)}
                  </div>
                </div>
              ))}
            </div>
          )
        ) : !stats || stats.recentStream.length === 0 ? (
          <p className="py-6 text-center text-xs opacity-55">
            当前筛选条件下暂无端口转发会话日志。
          </p>
        ) : (
          <div className="divide-y divide-slate-900/8 overflow-hidden rounded-2xl border border-slate-900/10 bg-white/45 text-xs dark:divide-white/10 dark:border-white/10 dark:bg-white/[0.03]">
            {stats.recentStream.map((row) => (
              <div
                key={row.id ?? `${row.ts}-${row.clientIp}`}
                className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-[11px] opacity-65">
                    {new Date(row.ts).toLocaleTimeString("zh-CN")}
                  </span>
                  <span className="font-medium">{row.serviceName}</span>
                  <span className="rounded bg-slate-900/6 px-1.5 py-0.5 font-mono text-[10px] dark:bg-white/10">
                    {row.protocol}
                  </span>
                  <span className="font-mono text-[11px]">
                    {row.clientIp} → {row.upstreamAddr}
                  </span>
                </div>
                <div className="font-mono text-[11px] opacity-75">
                  {row.sessionTimeMs.toFixed(0)}ms · ↓{formatBytes(row.bytesSent)} / ↑
                  {formatBytes(row.bytesReceived)}
                </div>
              </div>
            ))}
          </div>
        )}
      </GlassCard>
    </div>
  );
}
