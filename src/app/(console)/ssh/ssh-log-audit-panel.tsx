"use client";

import { GlassBadge, GlassButton, GlassCard, GlassTabs } from "@home-network/liquid-glass";
import { GlassInput } from "@home-network/liquid-glass/glass-input";
import { GlassSelect } from "@home-network/liquid-glass/glass-select";
import { NumberTicker } from "@home-network/magic-ui/number-ticker";
import { useCallback, useEffect, useMemo, useState } from "react";

import type { SshLogAuditReport } from "@/lib/ssh/log-analyzer";
import type { SshHostPublic } from "@/lib/ssh/types";

type SshLogAuditPanelProps = {
  hosts: SshHostPublic[];
  selectedHostId: string;
  onSelectHostId?: (id: string) => void;
  /** 当在单台主机的弹窗或主机配置中嵌入时隐藏主机切换下拉框 */
  hideHostSelector?: boolean;
};

type LogTab = "accepted" | "rejected";

function formatLogTime(ts: string): string {
  const parsed = Date.parse(ts);
  if (!Number.isFinite(parsed)) {
    return ts;
  }
  return new Date(parsed).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

export function SshLogAuditPanel({
  hosts,
  selectedHostId,
  onSelectHostId,
  hideHostSelector = false,
}: SshLogAuditPanelProps) {
  const [tab, setTab] = useState<LogTab>("accepted");
  const [report, setReport] = useState<SshLogAuditReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [keyword, setKeyword] = useState("");

  const activeHostId = selectedHostId || hosts[0]?.id || "";
  const hostOptions = useMemo(
    () =>
      hosts.map((h) => ({
        value: h.id,
        label: `${h.name} (${h.host})`,
      })),
    [hosts],
  );

  const fetchLogs = useCallback(async (hostId: string) => {
    if (!hostId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/ssh/hosts/${hostId}/logs`);
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        report?: SshLogAuditReport;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.report) {
        setError(data?.error ?? "读取 SSH 日志失败。");
        setReport(null);
        return;
      }
      setReport(data.report);
    } catch {
      setError("网络请求失败，无法拉取 SSH 审计日志。");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (activeHostId) {
      void fetchLogs(activeHostId);
    }
  }, [activeHostId, fetchLogs]);

  const filteredAccepted = useMemo(() => {
    if (!report) return [];
    const q = keyword.trim().toLowerCase();
    if (!q) return report.accepted;
    return report.accepted.filter(
      (item) =>
        item.user.toLowerCase().includes(q) ||
        item.ip.toLowerCase().includes(q) ||
        item.method.toLowerCase().includes(q) ||
        (item.detail?.toLowerCase().includes(q) ?? false),
    );
  }, [report, keyword]);

  const filteredRejected = useMemo(() => {
    if (!report) return [];
    const q = keyword.trim().toLowerCase();
    if (!q) return report.rejected;
    return report.rejected.filter(
      (item) =>
        item.user.toLowerCase().includes(q) ||
        item.ip.toLowerCase().includes(q) ||
        item.reason.toLowerCase().includes(q),
    );
  }, [report, keyword]);

  if (hosts.length === 0) {
    return (
      <GlassCard className="p-8 text-center text-xs opacity-70">
        请先添加至少一台 SSH 主机后再查看登录与拒绝日志分析。
      </GlassCard>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {/* 控制栏：选择目标主机 + 刷新 */}
      <GlassCard className="flex flex-wrap items-end justify-between gap-4 p-4">
        <div className="flex flex-wrap items-end gap-3">
          {!hideHostSelector && onSelectHostId ? (
            <GlassSelect
              label="审计目标主机"
              placeholder="选择主机"
              className="w-60"
              value={activeHostId}
              options={hostOptions}
              onValueChange={(val) => {
                if (val) onSelectHostId(val);
              }}
            />
          ) : null}

          {report ? (
            <span className="pb-1.5 font-mono text-[11px] opacity-60">数据源：{report.source}</span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2.5 pb-0.5">
          <GlassInput
            size="sm"
            className="w-52"
            placeholder="过滤用户名 / IP / 方式…"
            value={keyword}
            onValueChange={setKeyword}
          />
          <GlassButton
            size="sm"
            disabled={loading || !activeHostId}
            onClick={() => void fetchLogs(activeHostId)}
          >
            {loading ? "采集中…" : "重新分析日志"}
          </GlassButton>
        </div>
      </GlassCard>

      {error ? (
        <div
          role="alert"
          className="rounded-2xl border border-rose-500/30 bg-rose-500/12 px-4 py-3 text-xs text-rose-700 dark:text-rose-200"
        >
          {error}
        </div>
      ) : null}

      {/* 统计指标概览（Magic UI NumberTicker） */}
      {report ? (
        <div className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
          <GlassCard className="flex flex-col gap-1 p-4">
            <span className="text-[11px] opacity-60">近期成功登录会话</span>
            <div className="flex items-baseline gap-1.5 text-2xl font-bold text-emerald-600 dark:text-emerald-400">
              {report.summary.acceptedCount > 0 ? (
                <NumberTicker value={report.summary.acceptedCount} />
              ) : (
                <span>0</span>
              )}
              <span className="text-xs font-normal opacity-65">次</span>
            </div>
          </GlassCard>

          <GlassCard className="flex flex-col gap-1 p-4">
            <span className="text-[11px] opacity-60">被拒绝 / 失败尝试</span>
            <div className="flex items-baseline gap-1.5 text-2xl font-bold text-rose-600 dark:text-rose-400">
              {report.summary.rejectedCount > 0 ? (
                <NumberTicker value={report.summary.rejectedCount} />
              ) : (
                <span>0</span>
              )}
              <span className="text-xs font-normal opacity-65">次</span>
            </div>
          </GlassCard>

          <GlassCard className="flex flex-col gap-1 p-4">
            <span className="text-[11px] opacity-60">合法登录来源 IP</span>
            <div className="flex items-baseline gap-1.5 text-2xl font-bold text-sky-600 dark:text-sky-400">
              {report.summary.uniqueAcceptedIps > 0 ? (
                <NumberTicker value={report.summary.uniqueAcceptedIps} />
              ) : (
                <span>0</span>
              )}
              <span className="text-xs font-normal opacity-65">个</span>
            </div>
          </GlassCard>

          <GlassCard className="flex flex-col gap-1 p-4">
            <span className="text-[11px] opacity-60">可疑拦截来源 IP</span>
            <div className="flex items-baseline gap-1.5 text-2xl font-bold text-amber-600 dark:text-amber-400">
              {report.summary.uniqueRejectedIps > 0 ? (
                <NumberTicker value={report.summary.uniqueRejectedIps} />
              ) : (
                <span>0</span>
              )}
              <span className="text-xs font-normal opacity-65">个</span>
            </div>
          </GlassCard>
        </div>
      ) : null}

      {/* 高频被拒来源 IP 与探测用户名排行 */}
      {report && report.summary.rejectedCount > 0 ? (
        <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-2">
          <GlassCard className="flex flex-col gap-2.5 p-4">
            <span className="text-xs font-semibold opacity-80">高频被拒来源 IP Top 5</span>
            <div className="flex flex-wrap gap-2">
              {report.summary.topRejectedIps.map((item) => (
                <span
                  key={item.ip}
                  className="inline-flex items-center gap-1.5 rounded-full border border-rose-500/25 bg-rose-500/10 px-3 py-1 font-mono text-xs text-rose-700 dark:text-rose-200"
                >
                  <span>{item.ip}</span>
                  <span className="rounded-full bg-rose-500/20 px-1.5 py-0.2 text-[10px] font-bold">
                    {item.count}
                  </span>
                </span>
              ))}
            </div>
          </GlassCard>

          <GlassCard className="flex flex-col gap-2.5 p-4">
            <span className="text-xs font-semibold opacity-80">高频被拒探测用户名 Top 5</span>
            <div className="flex flex-wrap gap-2">
              {report.summary.topRejectedUsers.map((item) => (
                <span
                  key={item.user}
                  className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/25 bg-amber-500/10 px-3 py-1 font-mono text-xs text-amber-800 dark:text-amber-200"
                >
                  <span>{item.user}</span>
                  <span className="rounded-full bg-amber-500/20 px-1.5 py-0.2 text-[10px] font-bold">
                    {item.count}
                  </span>
                </span>
              ))}
            </div>
          </GlassCard>
        </div>
      ) : null}

      {/* 明细表格卡片 */}
      <GlassCard className="flex flex-col gap-3.5 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <GlassTabs
            aria-label="SSH 审计日志分类"
            size="sm"
            value={tab}
            onValueChange={(v) => setTab(v as LogTab)}
            options={[
              {
                value: "accepted",
                label: `成功登录会话 (${filteredAccepted.length})`,
              },
              {
                value: "rejected",
                label: `被拒绝登录记录 (${filteredRejected.length})`,
              },
            ]}
          />
        </div>

        {loading ? (
          <div className="space-y-2.5 py-4">
            <div className="h-9 animate-pulse rounded-xl bg-black/[0.04] dark:bg-white/[0.06]" />
            <div className="h-9 animate-pulse rounded-xl bg-black/[0.04] dark:bg-white/[0.06]" />
            <div className="h-9 animate-pulse rounded-xl bg-black/[0.04] dark:bg-white/[0.06]" />
          </div>
        ) : tab === "accepted" ? (
          filteredAccepted.length === 0 ? (
            <div className="py-10 text-center text-xs opacity-60">暂无匹配的成功登录记录。</div>
          ) : (
            <div className="max-h-[26rem] overflow-y-auto rounded-2xl border border-black/8 dark:border-white/10">
              <table className="w-full border-collapse text-left text-xs">
                <thead className="sticky top-0 z-10 bg-slate-200/90 text-[11px] uppercase backdrop-blur-md dark:bg-slate-900/90">
                  <tr>
                    <th className="px-3.5 py-2.5 font-medium opacity-70">时间</th>
                    <th className="px-3.5 py-2.5 font-medium opacity-70">登录用户</th>
                    <th className="px-3.5 py-2.5 font-medium opacity-70">来源 IP : 端口</th>
                    <th className="px-3.5 py-2.5 font-medium opacity-70">认证方式</th>
                    <th className="px-3.5 py-2.5 font-medium opacity-70">密钥 / 会话详情</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-black/6 dark:divide-white/8">
                  {filteredAccepted.map((entry) => (
                    <tr key={entry.id} className="transition-colors hover:bg-sky-500/[0.06]">
                      <td className="whitespace-nowrap px-3.5 py-2.5 font-mono opacity-80">
                        {formatLogTime(entry.timestamp)}
                      </td>
                      <td className="whitespace-nowrap px-3.5 py-2.5 font-mono font-semibold">
                        {entry.user}
                      </td>
                      <td className="whitespace-nowrap px-3.5 py-2.5 font-mono">
                        {entry.ip}
                        <span className="opacity-55">:{entry.port}</span>
                      </td>
                      <td className="whitespace-nowrap px-3.5 py-2.5">
                        <GlassBadge tint={0.78} className="bg-emerald-500 text-white">
                          {entry.method.toUpperCase()}
                        </GlassBadge>
                      </td>
                      <td className="max-w-xs truncate px-3.5 py-2.5 font-mono text-[11px] opacity-70">
                        {entry.detail ?? (entry.pid ? `PID ${entry.pid}` : "—")}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : filteredRejected.length === 0 ? (
          <div className="py-10 text-center text-xs opacity-60">
            未发现任何被拒绝或失败的 SSH 登录尝试，当前主机非常干净。
          </div>
        ) : (
          <div className="max-h-[26rem] overflow-y-auto rounded-2xl border border-black/8 dark:border-white/10">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="sticky top-0 z-10 bg-slate-200/90 text-[11px] uppercase backdrop-blur-md dark:bg-slate-900/90">
                <tr>
                  <th className="px-3.5 py-2.5 font-medium opacity-70">时间</th>
                  <th className="px-3.5 py-2.5 font-medium opacity-70">尝试用户</th>
                  <th className="px-3.5 py-2.5 font-medium opacity-70">来源 IP</th>
                  <th className="px-3.5 py-2.5 font-medium opacity-70">拒绝原因</th>
                  <th className="px-3.5 py-2.5 font-medium opacity-70">原始日志摘要</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/6 dark:divide-white/8">
                {filteredRejected.map((entry) => (
                  <tr key={entry.id} className="transition-colors hover:bg-rose-500/[0.06]">
                    <td className="whitespace-nowrap px-3.5 py-2.5 font-mono opacity-80">
                      {formatLogTime(entry.timestamp)}
                    </td>
                    <td className="whitespace-nowrap px-3.5 py-2.5 font-mono font-semibold text-rose-700 dark:text-rose-300">
                      {entry.user}
                    </td>
                    <td className="whitespace-nowrap px-3.5 py-2.5 font-mono">
                      {entry.ip}
                      {entry.port ? <span className="opacity-55">:{entry.port}</span> : null}
                    </td>
                    <td className="whitespace-nowrap px-3.5 py-2.5 font-medium">{entry.reason}</td>
                    <td
                      title={entry.rawMessage}
                      className="max-w-xs truncate px-3.5 py-2.5 font-mono text-[11px] opacity-70"
                    >
                      {entry.rawMessage}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </GlassCard>
    </div>
  );
}
