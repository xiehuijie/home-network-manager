"use client";

import { GlassBadge, GlassButton } from "@home-network/liquid-glass";
import { useState } from "react";

import type { RouterPublic, RouterStatus } from "@/lib/router/types";
import { apiFetch } from "@/lib/client/api";

import { formatBps, formatDateTime, formatUptimeCn } from "./shared";

type StatusOverviewPanelProps = {
  router: RouterPublic;
  status?: RouterStatus;
  onStatusUpdate?: (status: RouterStatus) => void;
};

export function StatusOverviewPanel({ router, status, onStatusUpdate }: StatusOverviewPanelProps) {
  const [localStatus, setLocalStatus] = useState<RouterStatus | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const active = localStatus ?? status ?? router.lastStatus;
  const system = active?.system;
  const displayStatus = refreshing ? "connecting" : (active?.status ?? "offline");

  async function handleRefresh() {
    if (refreshing) return;
    setRefreshing(true);
    setError(null);
    try {
      const data = await apiFetch<{ ok: boolean; status?: RouterStatus }>(
        `/api/routers/${router.id}/status`,
        { method: "POST", fallbackError: "刷新路由器状态失败" },
      );
      if (data.status) {
        setLocalStatus(data.status);
        onStatusUpdate?.(data.status);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "刷新路由器状态失败。");
    } finally {
      setRefreshing(false);
    }
  }

  function memoryText(): string {
    if (system?.memoryTotalMb === undefined) return "—";
    if (system.memoryUsedMb === undefined) {
      return `${system.memoryTotalMb} MB`;
    }
    const pct = Math.min(100, Math.round((system.memoryUsedMb / system.memoryTotalMb) * 100));
    return `${system.memoryUsedMb} / ${system.memoryTotalMb} MB (${pct}%)`;
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5">
          <span className="text-sm font-semibold">实时状态快照</span>
          {displayStatus === "online" ? (
            <GlassBadge tint={0.78} className="bg-emerald-500 text-white">
              ONLINE
            </GlassBadge>
          ) : displayStatus === "connecting" ? (
            <GlassBadge tint={0.78} className="bg-amber-500 text-white">
              SYNC
            </GlassBadge>
          ) : (
            <GlassBadge tint={0.78} className="bg-rose-500 text-white">
              OFFLINE
            </GlassBadge>
          )}
        </div>
        <GlassButton size="sm" disabled={refreshing} onClick={() => void handleRefresh()}>
          {refreshing ? "采集中…" : "刷新状态"}
        </GlassButton>
      </div>

      {error ? (
        <div
          role="alert"
          className="rounded-2xl border border-rose-500/30 bg-rose-500/12 px-4 py-2.5 text-xs text-rose-700 dark:text-rose-200"
        >
          {error}
        </div>
      ) : null}

      {!active ? (
        <div className="rounded-2xl border border-dashed border-slate-900/12 p-8 text-center text-xs opacity-60 dark:border-white/15">
          暂无状态快照，点击「刷新状态」立即采集。
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {[
              { label: "系统版本", value: system?.version ?? "未知" },
              { label: "设备型号", value: system?.model ?? "未知" },
              {
                label: "CPU 占用",
                value: system?.cpuPercent !== undefined ? `${system.cpuPercent}%` : "未知",
              },
              { label: "内存占用", value: memoryText() },
              { label: "WAN IP", value: active.wanIp ?? system?.wanIp ?? "—" },
              { label: "LAN IP", value: system?.lanIp ?? "—" },
              {
                label: "运行时长",
                value: formatUptimeCn(active.uptimeSeconds ?? system?.uptimeSeconds),
              },
              {
                label: "在线终端",
                value:
                  active.onlineClientCount !== undefined
                    ? `${active.onlineClientCount} 台`
                    : "未知",
              },
              { label: "下行速率", value: formatBps(active.traffic?.downBps) },
              { label: "上行速率", value: formatBps(active.traffic?.upBps) },
              {
                label: "最近采集",
                value: formatDateTime(active.collectedAt ?? active.lastCheckedAt),
              },
              { label: "管理地址", value: router.baseUrl },
            ].map((item) => (
              <div
                key={item.label}
                className="min-w-0 rounded-2xl border border-black/8 bg-black/[0.03] px-3.5 py-2.5 dark:border-white/10 dark:bg-white/[0.04]"
              >
                <div className="text-[11px] opacity-55">{item.label}</div>
                <div
                  className="mt-0.5 truncate font-mono text-xs font-medium"
                  title={String(item.value)}
                >
                  {item.value}
                </div>
              </div>
            ))}
          </div>

          {active.error ? (
            <div className="rounded-2xl border border-amber-500/35 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-950 dark:text-amber-100">
              最近一次采集异常
              {active.errorCode ? `（错误码 ${active.errorCode}）` : ""}：{active.error}
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
