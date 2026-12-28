"use client";

import { GlassBadge, GlassButton, GlassCard, GlassTabs } from "@home-network/liquid-glass";
import { GlassInput } from "@home-network/liquid-glass/glass-input";
import { useCallback, useEffect, useMemo, useState } from "react";

import type { HostProcessEntry, HostTaskManagerSnapshot } from "@/lib/host-config/types";
import type { SshHostPublic } from "@/lib/ssh/types";

import { confirmAction } from "../../components/console-feedback";

type TaskManagerPanelProps = {
  host: SshHostPublic;
};

type SortField = "cpu" | "mem" | "pid";

function formatMemMb(mb: number): string {
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`;
}

function formatRssKb(kb: number): string {
  if (kb >= 1024 * 1024) return `${(kb / (1024 * 1024)).toFixed(2)}G`;
  if (kb >= 1024) return `${(kb / 1024).toFixed(1)}M`;
  return `${kb}K`;
}

function formatUptime(sec: number): string {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}天 ${h}时 ${m}分`;
  if (h > 0) return `${h}时 ${m}分`;
  return `${m}分钟`;
}

export function TaskManagerPanel({ host }: TaskManagerPanelProps) {
  const [snapshot, setSnapshot] = useState<HostTaskManagerSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<"processes" | "ports">("processes");
  const [keyword, setKeyword] = useState("");
  const [sortBy, setSortBy] = useState<SortField>("cpu");
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [killingPid, setKillingPid] = useState<number | null>(null);

  const fetchSnapshot = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/ssh/hosts/${host.id}/config/processes`);
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        snapshot?: HostTaskManagerSnapshot;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.snapshot) {
        setError(data?.error ?? "采集任务管理器数据失败。");
        return;
      }
      setSnapshot(data.snapshot);
    } catch {
      setError("网络请求失败，无法获取进程与端口信息。");
    } finally {
      setLoading(false);
    }
  }, [host.id]);

  useEffect(() => {
    void fetchSnapshot();
  }, [fetchSnapshot]);

  useEffect(() => {
    if (!autoRefresh) return;
    const timer = setInterval(() => {
      void fetchSnapshot();
    }, 5000);
    return () => clearInterval(timer);
  }, [autoRefresh, fetchSnapshot]);

  const filteredProcesses = useMemo(() => {
    if (!snapshot) return [];
    const q = keyword.trim().toLowerCase();
    const list = q
      ? snapshot.processes.filter(
          (p) =>
            String(p.pid).includes(q) ||
            p.user.toLowerCase().includes(q) ||
            p.comm.toLowerCase().includes(q) ||
            p.command.toLowerCase().includes(q) ||
            p.listeningPorts.some((port) => port.toLowerCase().includes(q)),
        )
      : [...snapshot.processes];

    return list.sort((a, b) => {
      if (sortBy === "cpu") return b.cpuPercent - a.cpuPercent || b.memPercent - a.memPercent;
      if (sortBy === "mem") return b.rssKb - a.rssKb || b.cpuPercent - a.cpuPercent;
      return a.pid - b.pid;
    });
  }, [snapshot, keyword, sortBy]);

  const filteredPorts = useMemo(() => {
    if (!snapshot) return [];
    const q = keyword.trim().toLowerCase();
    if (!q) return snapshot.listeningPorts;
    return snapshot.listeningPorts.filter(
      (p) =>
        String(p.port).includes(q) ||
        p.protocol.toLowerCase().includes(q) ||
        p.localAddress.toLowerCase().includes(q) ||
        (p.processName?.toLowerCase().includes(q) ?? false) ||
        (p.pid !== undefined && String(p.pid).includes(q)),
    );
  }, [snapshot, keyword]);

  async function handleKill(proc: HostProcessEntry, signal: "TERM" | "KILL") {
    if (killingPid !== null) return;
    const actionText = signal === "KILL" ? "强制杀死 (SIGKILL)" : "优雅终止 (SIGTERM)";
    if (
      !(await confirmAction(
        `确定要向进程 PID ${proc.pid}（${proc.comm}）发送 ${actionText} 吗？\n命令：${proc.command.slice(0, 120)}`,
        { title: "终止进程", confirmLabel: signal === "KILL" ? "强制杀死" : "发送终止" },
      ))
    ) {
      return;
    }
    setKillingPid(proc.pid);
    setError(null);
    try {
      const res = await fetch(`/api/ssh/hosts/${host.id}/config/processes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pid: proc.pid, signal }),
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (!res.ok || !data?.ok) {
        setError(data?.error ?? `终止进程 PID ${proc.pid} 失败。`);
        return;
      }
      await fetchSnapshot();
    } catch {
      setError("请求失败，未能终止进程。");
    } finally {
      setKillingPid(null);
    }
  }

  const summary = snapshot?.summary;
  const memPct =
    summary && summary.memTotalMb > 0
      ? Math.min(100, Math.round((summary.memUsedMb / summary.memTotalMb) * 100))
      : 0;

  return (
    <div className="flex flex-col gap-3.5">
      {/* 系统负载摘要卡片 */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <GlassCard className="p-3">
          <div className="text-[11px] opacity-60">系统负载 (1 / 5 / 15m)</div>
          <div className="mt-1 font-mono text-sm font-semibold">
            {summary
              ? `${summary.load1m.toFixed(2)} / ${summary.load5m.toFixed(2)} / ${summary.load15m.toFixed(2)}`
              : "—"}
          </div>
          <div className="mt-0.5 text-[11px] opacity-55">
            {summary ? `${summary.cpuCores} 核 CPU` : ""}
          </div>
        </GlassCard>

        <GlassCard className="p-3">
          <div className="text-[11px] opacity-60">内存占用</div>
          <div className="mt-1 font-mono text-sm font-semibold">
            {summary
              ? `${formatMemMb(summary.memUsedMb)} / ${formatMemMb(summary.memTotalMb)}`
              : "—"}
          </div>
          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-black/10 dark:bg-white/10">
            <div
              className={`h-full rounded-full ${memPct > 85 ? "bg-rose-500" : memPct > 65 ? "bg-amber-500" : "bg-sky-500"}`}
              style={{ width: `${memPct}%` }}
            />
          </div>
        </GlassCard>

        <GlassCard className="p-3">
          <div className="text-[11px] opacity-60">进程与监听端口</div>
          <div className="mt-1 font-mono text-sm font-semibold">
            {snapshot
              ? `${snapshot.processes.length} 进程 · ${snapshot.listeningPorts.length} 端口`
              : "—"}
          </div>
          <div className="mt-0.5 text-[11px] opacity-55">
            {summary ? `运行中 ${summary.runningProcesses}` : ""}
          </div>
        </GlassCard>

        <GlassCard className="p-3">
          <div className="text-[11px] opacity-60">持续运行时长</div>
          <div className="mt-1 font-mono text-sm font-semibold">
            {summary ? formatUptime(summary.uptimeSeconds) : "—"}
          </div>
          <div className="mt-0.5 text-[11px] opacity-55">
            {summary && summary.swapTotalMb > 0
              ? `Swap ${formatMemMb(summary.swapUsedMb)} / ${formatMemMb(summary.swapTotalMb)}`
              : "未启用 Swap"}
          </div>
        </GlassCard>
      </div>

      {/* 工具栏 */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <GlassTabs
            aria-label="任务管理器视图"
            size="sm"
            value={viewMode}
            onValueChange={(v) => setViewMode(v as "processes" | "ports")}
            options={[
              { value: "processes", label: `进程列表 (${filteredProcesses.length})` },
              { value: "ports", label: `端口占用 (${filteredPorts.length})` },
            ]}
          />

          {viewMode === "processes" ? (
            <div className="flex items-center gap-1 rounded-full border border-black/10 bg-black/[0.03] px-2 py-1 text-[11px] dark:border-white/12 dark:bg-white/[0.04]">
              <span className="opacity-55">排序:</span>
              {(["cpu", "mem", "pid"] as const).map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setSortBy(key)}
                  className={`rounded-full px-2 py-0.5 transition ${
                    sortBy === key ? "bg-sky-600 text-white" : "opacity-70 hover:opacity-100"
                  }`}
                >
                  {key === "cpu" ? "CPU%" : key === "mem" ? "内存" : "PID"}
                </button>
              ))}
            </div>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <GlassInput
            size="sm"
            className="w-48"
            placeholder={viewMode === "processes" ? "搜索 PID / 命令 / 端口…" : "搜索端口 / 进程…"}
            value={keyword}
            onValueChange={setKeyword}
          />
          <label className="flex cursor-pointer items-center gap-1.5 text-xs opacity-80">
            <input
              type="checkbox"
              checked={autoRefresh}
              onChange={(e) => setAutoRefresh(e.target.checked)}
              className="size-3.5 rounded accent-sky-600"
            />
            <span>5s 自动刷新</span>
          </label>
          <GlassButton size="sm" disabled={loading} onClick={() => void fetchSnapshot()}>
            {loading ? "采集中…" : "刷新"}
          </GlassButton>
        </div>
      </div>

      {error ? (
        <div
          role="alert"
          className="rounded-2xl border border-rose-500/30 bg-rose-500/12 px-4 py-2.5 text-xs text-rose-700 dark:text-rose-200"
        >
          {error}
        </div>
      ) : null}

      {/* 表格区 */}
      <div className="max-h-[46vh] overflow-auto rounded-2xl border border-black/10 bg-white/50 dark:border-white/10 dark:bg-black/20">
        {viewMode === "processes" ? (
          <table className="w-full border-collapse text-left text-xs">
            <thead className="sticky top-0 z-10 border-b border-black/8 bg-slate-100/90 text-[11px] opacity-80 backdrop-blur dark:border-white/10 dark:bg-slate-900/90">
              <tr>
                <th className="px-3 py-2 font-medium">PID</th>
                <th className="px-3 py-2 font-medium">用户</th>
                <th className="px-3 py-2 font-medium">CPU%</th>
                <th className="px-3 py-2 font-medium">内存</th>
                <th className="px-3 py-2 font-medium">运行时长</th>
                <th className="px-3 py-2 font-medium">占用端口</th>
                <th className="px-3 py-2 font-medium">启动命令</th>
                <th className="px-3 py-2 text-right font-medium">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-black/6 dark:divide-white/6">
              {filteredProcesses.map((proc) => (
                <tr key={proc.pid} className="hover:bg-black/[0.025] dark:hover:bg-white/[0.03]">
                  <td className="px-3 py-2 font-mono font-medium">{proc.pid}</td>
                  <td className="px-3 py-2 font-mono opacity-80">{proc.user}</td>
                  <td className="px-3 py-2 font-mono">
                    <span
                      className={
                        proc.cpuPercent >= 50
                          ? "font-semibold text-rose-600 dark:text-rose-400"
                          : ""
                      }
                    >
                      {proc.cpuPercent.toFixed(1)}%
                    </span>
                  </td>
                  <td className="px-3 py-2 font-mono">
                    {formatRssKb(proc.rssKb)}{" "}
                    <span className="opacity-55">({proc.memPercent.toFixed(1)}%)</span>
                  </td>
                  <td className="px-3 py-2 font-mono opacity-75">{proc.elapsed}</td>
                  <td className="px-3 py-2">
                    {proc.listeningPorts.length > 0 ? (
                      <div className="flex flex-wrap gap-1">
                        {proc.listeningPorts.slice(0, 4).map((p) => (
                          <span
                            key={p}
                            className="rounded-md bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] text-sky-700 dark:text-sky-300"
                          >
                            {p}
                          </span>
                        ))}
                        {proc.listeningPorts.length > 4 ? (
                          <span className="text-[10px] opacity-60">
                            +{proc.listeningPorts.length - 4}
                          </span>
                        ) : null}
                      </div>
                    ) : (
                      <span className="opacity-35">—</span>
                    )}
                  </td>
                  <td className="max-w-xs px-3 py-2">
                    <div title={proc.command} className="truncate font-mono text-[11px]">
                      {proc.command}
                    </div>
                  </td>
                  <td className="px-3 py-2 text-right whitespace-nowrap">
                    {proc.pid > 1 ? (
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={killingPid === proc.pid}
                          onClick={() => void handleKill(proc, "TERM")}
                          className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] text-amber-700 transition hover:bg-amber-500/20 disabled:opacity-40 dark:text-amber-300"
                        >
                          终止
                        </button>
                        <button
                          type="button"
                          disabled={killingPid === proc.pid}
                          onClick={() => void handleKill(proc, "KILL")}
                          className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 text-[11px] text-rose-700 transition hover:bg-rose-500/20 disabled:opacity-40 dark:text-rose-300"
                        >
                          强杀
                        </button>
                      </div>
                    ) : (
                      <span className="text-[10px] opacity-40">系统保护</span>
                    )}
                  </td>
                </tr>
              ))}
              {!loading && filteredProcesses.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-8 text-center opacity-55">
                    无匹配的进程记录
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        ) : (
          <table className="w-full border-collapse text-left text-xs">
            <thead className="sticky top-0 z-10 border-b border-black/8 bg-slate-100/90 text-[11px] opacity-80 backdrop-blur dark:border-white/10 dark:bg-slate-900/90">
              <tr>
                <th className="px-3 py-2 font-medium">协议</th>
                <th className="px-3 py-2 font-medium">端口</th>
                <th className="px-3 py-2 font-medium">监听地址</th>
                <th className="px-3 py-2 font-medium">状态</th>
                <th className="px-3 py-2 font-medium">进程名</th>
                <th className="px-3 py-2 font-medium">PID</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-black/6 dark:divide-white/6">
              {filteredPorts.map((p, idx) => (
                <tr
                  key={`${p.protocol}-${p.localAddress}-${p.port}-${idx}`}
                  className="hover:bg-black/[0.025] dark:hover:bg-white/[0.03]"
                >
                  <td className="px-3 py-2">
                    <GlassBadge className="bg-indigo-500/15 text-indigo-700 uppercase dark:text-indigo-300">
                      {p.protocol}
                    </GlassBadge>
                  </td>
                  <td className="px-3 py-2 font-mono font-semibold text-sky-700 dark:text-sky-300">
                    {p.port}
                  </td>
                  <td className="px-3 py-2 font-mono">{p.localAddress}</td>
                  <td className="px-3 py-2 font-mono text-[11px] opacity-75">{p.state}</td>
                  <td className="px-3 py-2 font-medium">{p.processName ?? "—"}</td>
                  <td className="px-3 py-2 font-mono opacity-80">{p.pid ?? "—"}</td>
                </tr>
              ))}
              {!loading && filteredPorts.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center opacity-55">
                    无匹配的端口监听记录
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
