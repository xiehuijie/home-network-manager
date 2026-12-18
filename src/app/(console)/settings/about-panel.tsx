"use client";

import { GlassBadge, GlassButton, GlassCard } from "@home-network/liquid-glass";
import { useCallback, useEffect, useState } from "react";

import type { AppAboutInfo } from "@/lib/build-info";

function formatDateTime(iso: string | undefined): string {
  if (!iso) return "—";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  return new Date(ts).toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

function formatUptime(seconds: number): string {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (d > 0) return `${d}天 ${h}小时 ${m}分`;
  if (h > 0) return `${h}小时 ${m}分 ${s}秒`;
  if (m > 0) return `${m}分 ${s}秒`;
  return `${s}秒`;
}

export function AboutPanel() {
  const [info, setInfo] = useState<AppAboutInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copiedSha, setCopiedSha] = useState(false);
  const [copiedDiag, setCopiedDiag] = useState(false);

  const loadInfo = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/settings/about");
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        info?: AppAboutInfo;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.info) {
        setError(data?.error ?? "读取版本与构建信息失败。");
        return;
      }
      setInfo(data.info);
    } catch {
      setError("网络请求失败，无法读取关于信息。");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadInfo();
  }, [loadInfo]);

  async function handleCopySha() {
    if (!info?.build.commitSha) return;
    try {
      await navigator.clipboard.writeText(info.build.commitSha);
      setCopiedSha(true);
      setTimeout(() => setCopiedSha(false), 1800);
    } catch {
      // ignore
    }
  }

  async function handleCopyDiagnostics() {
    if (!info) return;
    const lines = [
      `App: ${info.appName} v${info.version}`,
      `Mode: ${info.mode}`,
      `Build Target: ${info.build.buildTarget}`,
      `Commit: ${info.build.commitSha || "unknown"} (${info.build.branch || "unknown"})`,
      `Commit Time: ${info.build.commitTime || "unknown"}`,
      `Build Time: ${info.build.buildTime || "unknown"}`,
      `Dirty: ${info.build.dirty ? "yes" : "no"}`,
      `Node.js: ${info.runtime.nodeVersion} | Next.js: ${info.runtime.nextVersion} | React: ${info.runtime.reactVersion}`,
      `Platform: ${info.runtime.platform}/${info.runtime.arch} (${info.runtime.hostname})`,
      `Uptime: ${formatUptime(info.runtime.uptimeSeconds)} | RSS: ${info.runtime.memoryRssMb} MB`,
    ];
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      setCopiedDiag(true);
      setTimeout(() => setCopiedDiag(false), 1800);
    } catch {
      // ignore
    }
  }

  if (loading && !info) {
    return (
      <GlassCard className="flex flex-col gap-3 p-6">
        <div className="h-6 w-48 animate-pulse rounded-lg bg-black/8 dark:bg-white/10" />
        <div className="h-24 animate-pulse rounded-2xl bg-black/6 dark:bg-white/8" />
      </GlassCard>
    );
  }

  if (error && !info) {
    return (
      <GlassCard className="p-5">
        <div className="text-xs text-rose-600 dark:text-rose-300">{error}</div>
      </GlassCard>
    );
  }

  if (!info) return null;

  const isDev = info.mode === "development";

  return (
    <div className="flex flex-col gap-5">
      {/* 顶部版本与运行模式概览 */}
      <GlassCard className="flex flex-col gap-4 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-base font-semibold tracking-tight">{info.appName}</h2>
              <GlassBadge tint={0.72} className="bg-sky-500 text-white">
                {`v${info.version}`}
              </GlassBadge>
              {isDev ? (
                <GlassBadge tint={0.78} className="bg-amber-500 text-white">
                  开发模式 · DEV
                </GlassBadge>
              ) : (
                <GlassBadge tint={0.78} className="bg-emerald-500 text-white">
                  生产构建 · PROD
                </GlassBadge>
              )}
              {info.build.dirty ? (
                <span className="rounded-full bg-amber-500/15 px-2 py-0.5 font-mono text-[10px] font-medium text-amber-700 dark:text-amber-300">
                  工作区有未提交变更
                </span>
              ) : null}
            </div>
            <p className="mt-1 text-xs opacity-65">
              {isDev
                ? "当前运行于本地开发服务器（Next.js Dev），以下实时展示本地 Git 仓库与开发态运行信息。"
                : "以下构建元数据已于编译期固化在产物中，可用于快速核对线上容器版本与发布来源。"}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <GlassButton size="sm" onClick={() => void handleCopyDiagnostics()}>
              {copiedDiag ? "已复制诊断信息" : "复制诊断信息"}
            </GlassButton>
            <GlassButton size="sm" disabled={loading} onClick={() => void loadInfo()}>
              {loading ? "刷新中…" : "刷新"}
            </GlassButton>
          </div>
        </div>

        {/* 核心构建 / 提交元数据网格 */}
        <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2 lg:grid-cols-3">
          <div className="rounded-2xl border border-black/8 bg-black/[0.025] p-3.5 dark:border-white/10 dark:bg-white/[0.03]">
            <div className="text-[11px] opacity-55">
              {isDev ? "当前 HEAD 提交哈希" : "构建 Commit 哈希"}
            </div>
            <div className="mt-1 flex items-center justify-between gap-2">
              <span
                title={info.build.commitSha || undefined}
                className="truncate font-mono font-semibold text-sky-700 dark:text-sky-300"
              >
                {info.build.commitShort || "未知"}
              </span>
              {info.build.commitSha ? (
                <button
                  type="button"
                  onClick={() => void handleCopySha()}
                  className="shrink-0 rounded-md bg-black/6 px-1.5 py-0.5 text-[10px] opacity-75 transition hover:opacity-100 dark:bg-white/10"
                >
                  {copiedSha ? "已复制" : "复制完整 SHA"}
                </button>
              ) : null}
            </div>
          </div>

          <div className="rounded-2xl border border-black/8 bg-black/[0.025] p-3.5 dark:border-white/10 dark:bg-white/[0.03]">
            <div className="text-[11px] opacity-55">Git 分支 / 构建目标</div>
            <div className="mt-1 truncate font-mono font-semibold">
              {info.build.branch || "—"}
              <span className="ml-1.5 text-[11px] font-normal opacity-60">
                ({info.build.buildTarget})
              </span>
            </div>
          </div>

          <div className="rounded-2xl border border-black/8 bg-black/[0.025] p-3.5 dark:border-white/10 dark:bg-white/[0.03]">
            <div className="text-[11px] opacity-55">
              {isDev ? "服务启动 / 配置时间" : "产物编译时间"}
            </div>
            <div className="mt-1 truncate font-mono font-medium">
              {formatDateTime(info.build.buildTime)}
            </div>
          </div>

          <div className="rounded-2xl border border-black/8 bg-black/[0.025] p-3.5 sm:col-span-2 dark:border-white/10 dark:bg-white/[0.03]">
            <div className="text-[11px] opacity-55">最后一次提交说明</div>
            <div
              title={info.build.commitMessage || undefined}
              className="mt-1 truncate font-medium"
            >
              {info.build.commitMessage || "—"}
            </div>
          </div>

          <div className="rounded-2xl border border-black/8 bg-black/[0.025] p-3.5 dark:border-white/10 dark:bg-white/[0.03]">
            <div className="text-[11px] opacity-55">提交时间</div>
            <div className="mt-1 truncate font-mono font-medium">
              {formatDateTime(info.build.commitTime)}
            </div>
          </div>
        </div>
      </GlassCard>

      {/* 开发模式专属信息卡片 */}
      {isDev && info.devInfo ? (
        <GlassCard className="flex flex-col gap-3.5 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold">开发模式工作区状态</h3>
              <p className="mt-0.5 font-mono text-[11px] opacity-60">{info.devInfo.cwd}</p>
            </div>
            <GlassBadge
              className={
                info.devInfo.dirtyFilesCount > 0
                  ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                  : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
              }
            >
              {info.devInfo.dirtyFilesCount > 0
                ? `${info.devInfo.dirtyFilesCount} 个未提交文件`
                : "工作区干净"}
            </GlassBadge>
          </div>

          {info.devInfo.recentCommits.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <div className="text-[11px] font-medium opacity-60">最近 5 条提交记录</div>
              <div className="divide-y divide-black/6 rounded-2xl border border-black/8 bg-black/[0.02] dark:divide-white/8 dark:border-white/10 dark:bg-white/[0.025]">
                {info.devInfo.recentCommits.map((c) => (
                  <div
                    key={c.shortSha}
                    className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-xs"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      <span className="shrink-0 rounded-md bg-sky-500/15 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-sky-700 dark:text-sky-300">
                        {c.shortSha}
                      </span>
                      <span className="truncate font-medium">{c.message}</span>
                    </div>
                    <span className="shrink-0 font-mono text-[11px] opacity-55">
                      {c.author} · {formatDateTime(c.date)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </GlassCard>
      ) : null}

      {/* 运行环境信息 */}
      <GlassCard className="flex flex-col gap-3.5 p-5">
        <div>
          <h3 className="text-sm font-semibold">运行环境与服务状态</h3>
          <p className="mt-0.5 text-xs opacity-65">
            当前控制端进程的运行时版本、宿主机与资源占用。
          </p>
        </div>

        <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-3">
          <div className="rounded-xl border border-black/8 bg-black/[0.025] p-3 dark:border-white/10 dark:bg-white/[0.03]">
            <div className="text-[11px] opacity-55">Node.js</div>
            <div className="mt-0.5 font-mono font-medium">{info.runtime.nodeVersion}</div>
          </div>
          <div className="rounded-xl border border-black/8 bg-black/[0.025] p-3 dark:border-white/10 dark:bg-white/[0.03]">
            <div className="text-[11px] opacity-55">Next.js / React</div>
            <div className="mt-0.5 font-mono font-medium">
              {info.runtime.nextVersion} / {info.runtime.reactVersion}
            </div>
          </div>
          <div className="rounded-xl border border-black/8 bg-black/[0.025] p-3 dark:border-white/10 dark:bg-white/[0.03]">
            <div className="text-[11px] opacity-55">运行平台 / 主机</div>
            <div className="mt-0.5 truncate font-mono font-medium">
              {info.runtime.platform}/{info.runtime.arch} · {info.runtime.hostname}
            </div>
          </div>
          <div className="rounded-xl border border-black/8 bg-black/[0.025] p-3 dark:border-white/10 dark:bg-white/[0.03]">
            <div className="text-[11px] opacity-55">进程运行时长</div>
            <div className="mt-0.5 font-mono font-medium">
              {formatUptime(info.runtime.uptimeSeconds)}
            </div>
          </div>
          <div className="rounded-xl border border-black/8 bg-black/[0.025] p-3 dark:border-white/10 dark:bg-white/[0.03]">
            <div className="text-[11px] opacity-55">内存占用 (RSS)</div>
            <div className="mt-0.5 font-mono font-medium">{info.runtime.memoryRssMb} MB</div>
          </div>
          <div className="rounded-xl border border-black/8 bg-black/[0.025] p-3 dark:border-white/10 dark:bg-white/[0.03]">
            <div className="text-[11px] opacity-55">数据目录 / 转发端口</div>
            <div className="mt-0.5 truncate font-mono font-medium">
              {info.runtime.dataDir} · :{info.runtime.previewProxyPort}
            </div>
          </div>
        </div>
      </GlassCard>
    </div>
  );
}
