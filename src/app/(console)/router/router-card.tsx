"use client";

import { GlassBadge, GlassButton } from "@home-network/liquid-glass";
import {
  GlassDropdownMenu,
  GlassDropdownMenuContent,
  GlassDropdownMenuItem,
  GlassDropdownMenuSeparator,
  GlassDropdownMenuTrigger,
} from "@home-network/liquid-glass/glass-dropdown-menu";
import { useState } from "react";

import { formatBytesShort } from "@/lib/format";
import type { RouterConnectionTestResult, RouterPublic, RouterStatus } from "@/lib/router/types";

import { ConsoleCard } from "../components/console-card";
import { confirmAction } from "../components/console-feedback";
import { formatUptimeCn } from "./panels/shared";

type RouterCardProps = {
  router: RouterPublic;
  runtimeStatus?: RouterStatus;
  refreshing: boolean;
  onRefresh: (routerId: string) => void;
  onOpenConfig: (router: RouterPublic) => void;
  onEdit: (router: RouterPublic) => void;
  onDeleted: (routerId: string) => void;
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

function formatRelativeTime(iso: string | undefined): string {
  if (!iso) return "尚未采集";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "尚未采集";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 5) return "刚刚更新";
  if (diffSec < 60) return `更新于 ${diffSec} 秒前`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `更新于 ${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `更新于 ${diffHour} 小时前`;
  return `更新于 ${Math.floor(diffHour / 24)} 天前`;
}

export function RouterCard({
  router,
  runtimeStatus,
  refreshing,
  onRefresh,
  onOpenConfig,
  onEdit,
  onDeleted,
}: RouterCardProps) {
  const [deleting, setDeleting] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<RouterConnectionTestResult | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const fallbackStatus = runtimeStatus ?? router.lastStatus;
  const status = refreshing ? "connecting" : (fallbackStatus?.status ?? "offline");
  const system = runtimeStatus?.system ?? router.lastStatus?.system;
  const isHistorical = status !== "online" && Boolean(system);

  async function handleDelete() {
    if (deleting) return;
    if (
      !(await confirmAction(`确定要删除路由器「${router.name}」吗？其监控状态将一并清除。`, {
        title: "删除路由器",
        confirmLabel: "确认删除",
      }))
    ) {
      return;
    }
    setDeleting(true);
    setActionError(null);
    try {
      const response = await fetch(`/api/routers/${router.id}`, { method: "DELETE" });
      if (!response.ok) {
        const data = (await response.json().catch(() => null)) as { error?: string } | null;
        setActionError(data?.error ?? "删除路由器失败。");
        return;
      }
      onDeleted(router.id);
    } catch {
      setActionError("删除路由器请求失败。");
    } finally {
      setDeleting(false);
    }
  }

  /** 测试连接接口在失败时同样返回 HTTP 200，必须用原生 fetch 读取 ok 字段 */
  async function handleTest() {
    if (testing) return;
    setTesting(true);
    setActionError(null);
    setTestResult(null);
    try {
      const response = await fetch(`/api/routers/${router.id}/test`, { method: "POST" });
      const data = (await response.json().catch(() => null)) as RouterConnectionTestResult | null;
      if (!data) {
        setActionError("连接测试请求失败，请检查网络连接。");
        return;
      }
      setTestResult(data);
      if (data.ok) {
        // 测试成功顺带刷新一次监控快照
        onRefresh(router.id);
      }
    } catch {
      setActionError("连接测试请求失败，请检查网络连接。");
    } finally {
      setTesting(false);
    }
  }

  return (
    <ConsoleCard className="flex flex-col gap-4 p-5">
      {/* 头部：名称 + 在线状态 Badge + 刷新/测试/Dropdown Menu */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h3 className="truncate text-base font-semibold tracking-tight">{router.name}</h3>
            {status === "online" ? (
              <GlassBadge tint={0.78} className="bg-emerald-500 text-white">
                ONLINE
              </GlassBadge>
            ) : status === "connecting" ? (
              <GlassBadge tint={0.78} className="bg-amber-500 text-white">
                SYNC
              </GlassBadge>
            ) : (
              <GlassBadge tint={0.78} className="bg-rose-500 text-white">
                OFFLINE
              </GlassBadge>
            )}
            {router.vendor === "ikuai" ? (
              <span className="rounded-full bg-sky-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-sky-700 dark:text-sky-300">
                iKuai
              </span>
            ) : null}
          </div>

          <p className="mt-1 truncate font-mono text-xs opacity-70">{router.baseUrl}</p>

          {router.description ? (
            <p className="mt-1 text-xs opacity-75">{router.description}</p>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <GlassButton
            size="sm"
            aria-label={`刷新 ${router.name} 状态`}
            title={refreshing ? "正在刷新该路由器…" : "刷新该路由器状态"}
            disabled={refreshing}
            className="h-8! w-8! px-0!"
            onClick={() => onRefresh(router.id)}
          >
            <RefreshIcon spinning={refreshing} />
          </GlassButton>

          <GlassDropdownMenu>
            <GlassDropdownMenuTrigger
              aria-label={`${router.name} 更多操作`}
              className="h-8! w-8! px-0! text-xs"
            >
              <MoreIcon />
            </GlassDropdownMenuTrigger>
            <GlassDropdownMenuContent align="end">
              <GlassDropdownMenuItem
                className="font-medium text-sky-600 dark:text-sky-400"
                onSelect={() => onOpenConfig(router)}
              >
                路由配置中心
              </GlassDropdownMenuItem>
              <GlassDropdownMenuItem onSelect={() => onEdit(router)}>
                编辑连接凭证
              </GlassDropdownMenuItem>
              <GlassDropdownMenuItem disabled={testing} onSelect={() => void handleTest()}>
                {testing ? "测试中…" : "测试连接"}
              </GlassDropdownMenuItem>
              <GlassDropdownMenuSeparator />
              <GlassDropdownMenuItem
                disabled={deleting}
                className="text-rose-600 dark:text-rose-400"
                onSelect={() => void handleDelete()}
              >
                {deleting ? "正在删除…" : "删除路由器"}
              </GlassDropdownMenuItem>
            </GlassDropdownMenuContent>
          </GlassDropdownMenu>
        </div>
      </div>

      {/* 状态摘要面板（支持展示当前在线信息或离线后的历史快照） */}
      {fallbackStatus ? (
        <div className="flex flex-col gap-2.5 rounded-2xl border border-black/8 bg-black/[0.03] p-3.5 text-xs dark:border-white/10 dark:bg-white/[0.04]">
          <div className="grid grid-cols-2 gap-x-4 gap-y-2.5 sm:grid-cols-3">
            <div className="min-w-0">
              <div className="text-[11px] opacity-55">系统版本</div>
              <div className="mt-0.5 truncate font-medium" title={system?.version}>
                {system?.version ?? "—"}
              </div>
            </div>

            <div className="min-w-0">
              <div className="text-[11px] opacity-55">设备型号</div>
              <div className="mt-0.5 truncate font-medium">{system?.model ?? "—"}</div>
            </div>

            <div className="min-w-0">
              <div className="text-[11px] opacity-55">WAN IP</div>
              <div className="mt-0.5 truncate font-mono font-medium">
                {runtimeStatus?.wanIp ?? system?.wanIp ?? "—"}
              </div>
            </div>

            <div className="min-w-0">
              <div className="text-[11px] opacity-55">运行时长</div>
              <div className="mt-0.5 truncate font-mono font-medium">
                {formatUptimeCn(
                  runtimeStatus?.uptimeSeconds ??
                    system?.uptimeSeconds ??
                    router.lastStatus?.uptimeSeconds,
                )}
              </div>
            </div>

            <div className="min-w-0">
              <div className="text-[11px] opacity-55">在线终端</div>
              <div className="mt-0.5 truncate font-mono font-medium">
                {runtimeStatus?.onlineClientCount ?? router.lastStatus?.onlineClientCount ?? "—"} 台
              </div>
            </div>

            <div className="min-w-0">
              <div className="text-[11px] opacity-55">实时速率 ↓/↑</div>
              <div className="mt-0.5 truncate font-mono font-medium">
                {runtimeStatus?.traffic?.downBps !== undefined ||
                runtimeStatus?.traffic?.upBps !== undefined
                  ? `↓ ${formatBytesShort(runtimeStatus?.traffic?.downBps)}/s · ↑ ${formatBytesShort(
                      runtimeStatus?.traffic?.upBps,
                    )}/s`
                  : "—"}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-black/6 pt-2 text-[11px] opacity-65 dark:border-white/8">
            <span>
              {formatRelativeTime(
                runtimeStatus?.lastCheckedAt ??
                  runtimeStatus?.collectedAt ??
                  router.lastStatus?.lastCheckedAt,
              )}
              {isHistorical ? "（历史快照）" : ""}
            </span>
            {status === "offline" && fallbackStatus.error ? (
              <span
                title={fallbackStatus.error}
                className="max-w-[60%] truncate text-rose-600 dark:text-rose-300"
              >
                连接异常：{fallbackStatus.error}
              </span>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="rounded-2xl border border-black/8 bg-black/[0.025] px-3.5 py-3 text-xs opacity-65 dark:border-white/10 dark:bg-white/[0.03]">
          {status === "connecting"
            ? "正在后台连接 iKuai API 并采集系统信息…"
            : "暂无状态快照，请点击刷新或通过「测试连接」采集。"}
        </div>
      )}

      {/* 标签 */}
      {router.tags.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {router.tags.map((tag) => (
            <span
              key={tag}
              className="rounded-full border border-black/10 bg-black/[0.04] px-2 py-0.5 text-[11px] opacity-75 dark:border-white/12 dark:bg-white/[0.06]"
            >
              #{tag}
            </span>
          ))}
        </div>
      ) : null}

      {testResult ? (
        <div
          className={`rounded-2xl border px-3.5 py-2.5 text-xs ${
            testResult.ok
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-900 dark:text-emerald-100"
              : "border-amber-500/35 bg-amber-500/10 text-amber-950 dark:text-amber-100"
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium">
              {testResult.ok ? "连接测试通过" : "连接测试未通过"} · 耗时 {testResult.latencyMs} ms
            </span>
            {(testResult.version ?? testResult.system?.version) ? (
              <span className="font-mono text-[11px] opacity-80">
                {testResult.version ?? testResult.system?.version}
              </span>
            ) : null}
          </div>
          {testResult.error ? (
            <p className="mt-1 leading-relaxed opacity-90">{testResult.error}</p>
          ) : null}
        </div>
      ) : null}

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
