"use client";

import { GlassBadge, GlassButton } from "@home-network/liquid-glass";
import { ConsoleCard } from "../components/console-card";
import {
  GlassDropdownMenu,
  GlassDropdownMenuContent,
  GlassDropdownMenuItem,
  GlassDropdownMenuSeparator,
  GlassDropdownMenuTrigger,
} from "@home-network/liquid-glass/glass-dropdown-menu";
import { useState } from "react";

import type { SshHostPublic, SshHostRuntimeStatus } from "@/lib/ssh/types";

import { confirmAction } from "../components/console-feedback";

import type { HostConfigSection } from "./host-config-modal";

type HostCardProps = {
  host: SshHostPublic;
  runtimeStatus?: SshHostRuntimeStatus;
  nowMs: number;
  refreshing: boolean;
  openingTerminal: boolean;
  onRefresh: (hostId: string) => void;
  onOpenConfig: (host: SshHostPublic, section?: HostConfigSection) => void;
  onEditProxy: (host: SshHostPublic) => void;
  onEdit: (host: SshHostPublic) => void;
  onDeleted: (hostId: string) => void;
  onOpenTerminal: (host: SshHostPublic) => void;
  onOpenAiTerminal: (host: SshHostPublic) => void;
  onOpenFiles: (host: SshHostPublic) => void;
};

function RefreshIcon({ spinning }: { spinning: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`size-3.5 ${spinning ? "animate-spin" : ""}`}
    >
      <path d="M16.5 10a6.5 6.5 0 1 1-1.6-4.27" />
      <path d="M16.5 3.5v3.2h-3.2" />
    </svg>
  );
}

function MoreIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" fill="currentColor" className="size-4">
      <circle cx="4.5" cy="10" r="1.4" />
      <circle cx="10" cy="10" r="1.4" />
      <circle cx="15.5" cy="10" r="1.4" />
    </svg>
  );
}

function formatUptime(seconds: number | undefined): string {
  if (seconds === undefined || !Number.isFinite(seconds)) return "—";
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}天 ${hours}小时`;
  if (hours > 0) return `${hours}小时 ${mins}分`;
  return `${Math.max(1, mins)}分钟`;
}

function formatMemory(usedMb: number | undefined, totalMb: number | undefined): string {
  if (totalMb === undefined) return "—";
  const formatSize = (mb: number) =>
    mb >= 1024 ? `${(mb / 1024).toFixed(1)}G` : `${Math.round(mb)}M`;
  if (usedMb === undefined) return formatSize(totalMb);
  const pct = Math.min(100, Math.round((usedMb / totalMb) * 100));
  return `${formatSize(usedMb)} / ${formatSize(totalMb)} (${pct}%)`;
}

function formatDisk(usedGb: number | undefined, totalGb: number | undefined): string {
  if (totalGb === undefined) return "—";
  if (usedGb === undefined) return `${totalGb}G`;
  const pct = Math.min(100, Math.round((usedGb / totalGb) * 100));
  return `${usedGb}G / ${totalGb}G (${pct}%)`;
}

function formatRelativeTime(iso: string | undefined, nowMs: number): string {
  if (!iso) return "尚未采集";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "尚未采集";
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 5) return "刚刚更新";
  if (diffSec < 60) return `更新于 ${diffSec} 秒前`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `更新于 ${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `更新于 ${diffHour} 小时前`;
  const diffDay = Math.floor(diffHour / 24);
  return `更新于 ${diffDay} 天前`;
}

export function HostCard({
  host,
  runtimeStatus,
  nowMs,
  refreshing,
  openingTerminal,
  onRefresh,
  onOpenConfig,
  onEditProxy,
  onEdit,
  onDeleted,
  onOpenTerminal,
  onOpenAiTerminal,
  onOpenFiles,
}: HostCardProps) {
  const [deleting, setDeleting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const status = refreshing ? "connecting" : (runtimeStatus?.status ?? "connecting");
  const telemetry = runtimeStatus?.telemetry ?? host.lastTelemetry;
  const isHistorical = status !== "online" && Boolean(telemetry);
  const fingerprintRejected = Boolean(
    runtimeStatus?.attempts?.some((attempt) => !attempt.ok && attempt.kind === "fingerprint"),
  );

  async function handleDelete() {
    if (deleting) return;
    if (
      !(await confirmAction(`确定要删除主机「${host.name}」吗？该主机关联的活跃终端也会被关闭。`, {
        title: "删除主机",
        confirmLabel: "确认删除",
      }))
    ) {
      return;
    }
    setDeleting(true);
    setActionError(null);
    try {
      const response = await fetch(`/api/ssh/hosts/${host.id}`, { method: "DELETE" });
      if (!response.ok) {
        setActionError("删除主机失败。");
        return;
      }
      onDeleted(host.id);
    } catch {
      setActionError("删除主机请求失败。");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <ConsoleCard className="flex flex-col gap-4 p-5">
      {/* 头部：名称 + 在线状态 Badge + 终端/单台刷新/Dropdown Menu */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h3 className="truncate text-base font-semibold tracking-tight">{host.name}</h3>
            {status === "online" ? (
              <GlassBadge tint={0.78} className="bg-emerald-500 text-white">
                ONLINE
              </GlassBadge>
            ) : status === "connecting" ? (
              <GlassBadge tint={0.78} className="bg-sky-500 text-white">
                SYNC
              </GlassBadge>
            ) : fingerprintRejected ||
              runtimeStatus?.errorCode === "FINGERPRINT_MISMATCH" ||
              runtimeStatus?.errorCode === "FINGERPRINT_UNTRUSTED" ? (
              <GlassBadge tint={0.78} className="bg-amber-500 text-white">
                KEY CHECK
              </GlassBadge>
            ) : (
              <GlassBadge tint={0.78} className="bg-rose-500 text-white">
                OFFLINE
              </GlassBadge>
            )}
            {host.proxy?.enabled && host.proxy.url ? (
              <span
                title={`会话代理已启用: ${host.proxy.url}`}
                className="rounded-full bg-violet-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-violet-700 dark:text-violet-300"
              >
                PROXY
              </span>
            ) : null}
          </div>

          {fingerprintRejected ? (
            <p className="mt-1 text-[11px] font-medium text-amber-700 dark:text-amber-300">
              已拒绝主机指纹不匹配的入口：
              {runtimeStatus?.attempts
                ?.filter((attempt) => !attempt.ok && attempt.kind === "fingerprint")
                .map((attempt) => attempt.label)
                .join("、")}
            </p>
          ) : null}

          <p className="mt-1 truncate font-mono text-xs opacity-70">
            {host.username} @{" "}
            {host.endpoints
              .filter((endpoint) => endpoint.enabled)
              .map((endpoint) => `${endpoint.label} ${endpoint.host}:${endpoint.port}`)
              .join(" · ") || `${host.host}:${host.port}`}
          </p>

          {host.description ? <p className="mt-1 text-xs opacity-75">{host.description}</p> : null}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <GlassButton
            size="sm"
            aria-label={`刷新 ${host.name} 状态`}
            title={refreshing ? "正在刷新该主机…" : "刷新该主机状态"}
            disabled={refreshing}
            className="h-8! w-8! px-0!"
            onClick={() => onRefresh(host.id)}
          >
            <RefreshIcon spinning={refreshing} />
          </GlassButton>

          <GlassDropdownMenu>
            <GlassDropdownMenuTrigger
              aria-label={`${host.name} 更多操作`}
              className="h-8! w-8! px-0! text-xs"
            >
              <MoreIcon />
            </GlassDropdownMenuTrigger>
            <GlassDropdownMenuContent align="end">
              <GlassDropdownMenuItem
                disabled={openingTerminal}
                className="font-medium text-sky-600 dark:text-sky-400"
                onSelect={() => onOpenTerminal(host)}
              >
                {openingTerminal ? "正在打开终端…" : "打开终端"}
              </GlassDropdownMenuItem>
              <GlassDropdownMenuItem
                disabled={openingTerminal}
                className="font-medium text-violet-600 dark:text-violet-400"
                onSelect={() => onOpenAiTerminal(host)}
              >
                {openingTerminal ? "正在打开 AI 终端…" : "AI 终端"}
              </GlassDropdownMenuItem>
              <GlassDropdownMenuItem
                className="font-medium text-amber-600 dark:text-amber-400"
                onSelect={() => onOpenFiles(host)}
              >
                文件管理
              </GlassDropdownMenuItem>
              <GlassDropdownMenuSeparator />
              <GlassDropdownMenuItem
                className="font-medium"
                onSelect={() => onOpenConfig(host, "hostname")}
              >
                主机配置中心
              </GlassDropdownMenuItem>
              <GlassDropdownMenuSeparator />
              <GlassDropdownMenuItem onSelect={() => onEditProxy(host)}>
                主机代理设置
              </GlassDropdownMenuItem>
              <GlassDropdownMenuItem onSelect={() => onEdit(host)}>
                编辑连接凭证
              </GlassDropdownMenuItem>
              <GlassDropdownMenuSeparator />
              <GlassDropdownMenuItem
                disabled={deleting}
                className="text-rose-600 dark:text-rose-400"
                onSelect={() => void handleDelete()}
              >
                {deleting ? "正在删除…" : "删除主机"}
              </GlassDropdownMenuItem>
            </GlassDropdownMenuContent>
          </GlassDropdownMenu>
        </div>
      </div>

      {/* 系统信息面板（支持展示当前在线信息或离线后的历史信息） */}
      {telemetry ? (
        <div className="flex flex-col gap-2.5 rounded-2xl border border-black/8 bg-black/[0.03] p-3.5 text-xs dark:border-white/10 dark:bg-white/[0.04]">
          <div className="grid grid-cols-2 gap-x-4 gap-y-2.5 sm:grid-cols-3">
            <div className="min-w-0">
              <div className="text-[11px] opacity-55">系统版本</div>
              <div
                title={telemetry.osVersion ?? telemetry.kernel}
                className="mt-0.5 truncate font-medium"
              >
                {telemetry.osVersion ?? telemetry.kernel ?? "—"}
              </div>
            </div>

            <div className="min-w-0">
              <div className="text-[11px] opacity-55">运行时长</div>
              <div className="mt-0.5 truncate font-mono font-medium">
                {formatUptime(telemetry.uptimeSeconds)}
              </div>
            </div>

            <div className="min-w-0">
              <div className="text-[11px] opacity-55">IP / 网卡</div>
              <div
                title={telemetry.ipAddresses.join(", ")}
                className="mt-0.5 truncate font-mono font-medium"
              >
                {telemetry.ipAddresses[0] ?? host.host}
                {telemetry.nicCount !== undefined ? ` · ${telemetry.nicCount} 网卡` : ""}
              </div>
            </div>

            <div className="min-w-0">
              <div className="text-[11px] opacity-55">内存占用</div>
              <div className="mt-0.5 truncate font-mono font-medium">
                {formatMemory(telemetry.memoryUsedMb, telemetry.memoryTotalMb)}
              </div>
            </div>

            <div className="min-w-0">
              <div className="text-[11px] opacity-55">硬盘（/）</div>
              <div className="mt-0.5 truncate font-mono font-medium">
                {formatDisk(telemetry.diskUsedGb, telemetry.diskTotalGb)}
              </div>
            </div>

            <div className="min-w-0">
              <div className="text-[11px] opacity-55">1 分钟负载</div>
              <div className="mt-0.5 truncate font-mono font-medium">
                {telemetry.loadAvg1m ?? "—"}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-black/6 pt-2 text-[11px] opacity-65 dark:border-white/8">
            <span>
              {formatRelativeTime(telemetry.collectedAt, nowMs)}
              {isHistorical ? "（历史快照）" : ""}
            </span>
            {telemetry.ipAddresses.length > 1 ? (
              <span className="truncate font-mono">共 {telemetry.ipAddresses.length} 个 IP</span>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="rounded-2xl border border-black/8 bg-black/[0.025] px-3.5 py-3 text-xs opacity-65 dark:border-white/10 dark:bg-white/[0.03]">
          {status === "connecting"
            ? "正在后台建立 SSH 状态连接并采集系统信息…"
            : runtimeStatus?.error
              ? `暂无系统信息：${runtimeStatus.error}`
              : "暂无系统信息，请点击刷新重新采集。"}
        </div>
      )}

      {/* 标签与离线告警 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {host.tags.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {host.tags.map((tag) => (
              <span
                key={tag}
                className="rounded-full border border-black/10 bg-black/[0.04] px-2 py-0.5 text-[11px] opacity-75 dark:border-white/12 dark:bg-white/[0.06]"
              >
                #{tag}
              </span>
            ))}
          </div>
        ) : (
          <span />
        )}

        {status === "offline" && runtimeStatus?.error && telemetry ? (
          <span
            title={runtimeStatus.error}
            className="max-w-xs truncate text-[11px] text-rose-600 dark:text-rose-300"
          >
            连接断开：{runtimeStatus.error}
          </span>
        ) : null}
      </div>

      {actionError ? (
        <div
          role="alert"
          className="rounded-2xl border border-rose-500/30 bg-rose-500/12 px-3.5 py-2 text-xs text-rose-700 dark:text-rose-200"
        >
          {actionError}
        </div>
      ) : null}
    </ConsoleCard>
  );
}
