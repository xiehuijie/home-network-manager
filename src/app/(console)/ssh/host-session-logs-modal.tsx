"use client";

import { GlassBadge, GlassButton } from "@home-network/liquid-glass";
import { GlassInput } from "@home-network/liquid-glass/glass-input";
import { useCallback, useEffect, useRef, useState } from "react";

import { DraggableGlassDialog } from "../components/draggable-glass-dialog";

import type {
  SshActivityCategory,
  SshActivityDetail,
  SshActivityStatus,
  SshActivitySummary,
  SshHostPublic,
} from "@/lib/ssh/types";

type HostSessionLogsModalProps = {
  host: SshHostPublic | null;
  onClose: () => void;
};

const CATEGORY_LABELS: Record<SshActivityCategory, string> = {
  host: "主机管理",
  terminal: "交互终端",
  files: "文件管理",
  software: "软件包管理",
  mesh: "组网管理",
  proxy: "透明代理",
  services: "服务管理",
  tunnel: "内网转发",
  other: "其他",
};

const FILTER_TABS: Array<{ id: SshActivityCategory | "all"; label: string }> = [
  { id: "all", label: "全部" },
  { id: "software", label: "软件包管理" },
  { id: "terminal", label: "交互终端" },
  { id: "files", label: "文件管理" },
  { id: "host", label: "主机管理" },
  { id: "proxy", label: "透明代理" },
  { id: "mesh", label: "组网管理" },
  { id: "services", label: "服务管理" },
  { id: "tunnel", label: "内网转发" },
];

type MetaPill = { label: string; cls: string; title?: string };

function buildMetadataPills(item: SshActivitySummary): MetaPill[] {
  const pills: MetaPill[] = [];
  const meta = item.metadata;

  if (meta?.adapter) {
    pills.push({
      label: meta.adapter,
      cls: "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300",
      title: `系统适配器: ${meta.adapter}`,
    });
  }
  if (meta?.packageName) {
    pills.push({
      label: meta.packageName,
      cls: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
      title: `软件包: ${meta.packageName}`,
    });
  }
  if (meta?.extraAction) {
    pills.push({
      label: meta.action ? `${meta.action} · ${meta.extraAction}` : meta.extraAction,
      cls: "bg-teal-500/15 text-teal-700 dark:text-teal-300",
    });
  } else if (meta?.action) {
    pills.push({
      label: meta.action,
      cls: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
    });
  }
  if (meta?.transport) {
    pills.push({
      label: meta.transport.toUpperCase(),
      cls: "bg-cyan-500/15 text-cyan-700 dark:text-cyan-300",
      title: `传输通道: ${meta.transport}`,
    });
  }
  if (meta?.target) {
    pills.push({
      label: meta.target,
      cls: "bg-slate-500/15 text-slate-700 dark:text-slate-300",
      title: `目标: ${meta.target}`,
    });
  }
  if (item.proxyUrl) {
    pills.push({
      label: "PROXY",
      cls: "bg-violet-500/15 text-violet-700 dark:text-violet-300",
      title: `代理: ${item.proxyUrl}`,
    });
  }
  if (item.asRoot) {
    pills.push({
      label: "root",
      cls: "bg-rose-500/12 text-rose-700 dark:text-rose-300",
      title: "以 root / sudo 提权执行",
    });
  }
  return pills;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function formatDuration(ms?: number): string {
  if (ms === undefined) return "进行中";
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const min = Math.floor(ms / 60_000);
  const sec = Math.floor((ms % 60_000) / 1000);
  return `${min}m ${sec}s`;
}

function formatTime(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

function statusBadgeMeta(status: SshActivityStatus): { label: string; cls: string } {
  switch (status) {
    case "active":
      return { label: "活跃中", cls: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" };
    case "completed":
      return { label: "成功", cls: "bg-sky-500/15 text-sky-700 dark:text-sky-300" };
    case "failed":
      return { label: "失败", cls: "bg-rose-500/15 text-rose-700 dark:text-rose-300" };
    case "cancelled":
      return { label: "已终止", cls: "bg-amber-500/18 text-amber-700 dark:text-amber-300" };
    case "closed":
      return { label: "已关闭", cls: "bg-slate-500/15 text-slate-700 dark:text-slate-300" };
  }
}

export function HostSessionLogsModal({ host, onClose }: HostSessionLogsModalProps) {
  const [items, setItems] = useState<SshActivitySummary[]>([]);
  const [total, setTotal] = useState(0);
  const [activeCount, setActiveCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [category, setCategory] = useState<SshActivityCategory | "all">("all");
  const [onlyActive, setOnlyActive] = useState(false);
  const [search, setSearch] = useState("");
  const [clearing, setClearing] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<SshActivityDetail | null>(null);
  const [transcript, setTranscript] = useState("");
  const [liveConnected, setLiveConnected] = useState(false);
  const [autoFollow, setAutoFollow] = useState(true);
  const [copied, setCopied] = useState(false);
  const logBoxRef = useRef<HTMLPreElement | null>(null);

  const fetchList = useCallback(async () => {
    if (!host) return;
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (category !== "all") qs.set("category", category);
      if (onlyActive) qs.set("status", "active");
      if (search.trim()) qs.set("search", search.trim());
      qs.set("limit", "80");

      const res = await fetch(`/api/ssh/hosts/${host.id}/activities?${qs.toString()}`);
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        items?: SshActivitySummary[];
        total?: number;
        activeCount?: number;
      } | null;

      if (data?.ok && Array.isArray(data.items)) {
        setItems(data.items);
        setTotal(data.total ?? data.items.length);
        setActiveCount(data.activeCount ?? 0);
        setSelectedId((prev) => {
          if (prev && data.items!.some((it) => it.id === prev)) {
            return prev;
          }
          return data.items![0]?.id ?? null;
        });
      }
    } finally {
      setLoading(false);
    }
  }, [host, category, onlyActive, search]);

  useEffect(() => {
    if (!host) {
      setItems([]);
      setSelectedId(null);
      setDetail(null);
      setTranscript("");
      return;
    }
    void fetchList();
  }, [host, fetchList]);

  // 订阅选中会话的只读 SSE 实时流（活跃中持续推流，已结束一次性加载完整回放）
  useEffect(() => {
    if (!host || !selectedId) {
      setDetail(null);
      setTranscript("");
      setLiveConnected(false);
      return;
    }

    const es = new EventSource(`/api/ssh/hosts/${host.id}/activities/${selectedId}/stream`);
    setLiveConnected(false);

    es.addEventListener("snapshot", (event) => {
      try {
        const snap = JSON.parse((event as MessageEvent).data) as SshActivityDetail;
        setDetail(snap);
        setTranscript(snap.transcript || "");
        setLiveConnected(snap.status === "active");
      } catch {
        // ignore
      }
    });

    es.addEventListener("chunk", (event) => {
      try {
        const payload = JSON.parse((event as MessageEvent).data) as { data?: string };
        if (payload.data) {
          setTranscript((prev) => prev + payload.data);
        }
      } catch {
        // ignore
      }
    });

    es.addEventListener("done", (event) => {
      try {
        const payload = JSON.parse((event as MessageEvent).data) as {
          status?: SshActivityStatus;
          exitCode?: number | null;
          error?: string;
          endedAt?: string;
          durationMs?: number;
        };
        setLiveConnected(false);
        setDetail((prev) =>
          prev
            ? {
                ...prev,
                status: payload.status ?? prev.status,
                exitCode: payload.exitCode ?? prev.exitCode,
                error: payload.error ?? prev.error,
                endedAt: payload.endedAt ?? prev.endedAt,
                durationMs: payload.durationMs ?? prev.durationMs,
              }
            : prev,
        );
      } catch {
        // ignore
      }
      es.close();
    });

    es.onerror = () => {
      setLiveConnected(false);
      es.close();
    };

    return () => {
      es.close();
    };
  }, [host, selectedId]);

  useEffect(() => {
    if (!autoFollow || !logBoxRef.current) return;
    logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight;
  }, [transcript, autoFollow]);

  if (!host) return null;

  async function handleClearHistory() {
    if (!host || clearing) return;
    if (
      !window.confirm(`确定清空「${host.name}」的已结束历史 SSH 会话记录吗？（活跃会话会保留）`)
    ) {
      return;
    }
    setClearing(true);
    try {
      await fetch(`/api/ssh/hosts/${host.id}/activities`, { method: "DELETE" });
      await fetchList();
    } finally {
      setClearing(false);
    }
  }

  async function handleCopyTranscript() {
    if (!transcript) return;
    try {
      await navigator.clipboard.writeText(transcript);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore
    }
  }

  async function handleCancelActivity(target: SshActivitySummary) {
    if (!host || cancellingId) return;
    const label = target.kind === "task" ? "任务" : "会话";
    if (!window.confirm(`确定要提前强制终止该${label}「${target.reason}」吗？`)) {
      return;
    }
    setCancellingId(target.id);
    try {
      const res = await fetch(`/api/ssh/hosts/${host.id}/activities/${target.id}/cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        activity?: SshActivityDetail;
      } | null;
      if (data?.activity && selectedId === target.id) {
        setDetail(data.activity);
        setTranscript(data.activity.transcript);
        setLiveConnected(false);
      }
      await fetchList();
    } finally {
      setCancellingId(null);
    }
  }

  return (
    <DraggableGlassDialog
      open={Boolean(host)}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={`SSH 会话日志与实时查看 · ${host.name}`}
      subtitle={`${host.username}@${host.host}:${host.port} · 共 ${total} 条记录，当前活跃 ${activeCount} 个会话`}
      widthClassName="w-[min(96vw,72rem)]"
    >
      <div className="flex flex-col gap-3">
        {/* 顶部筛选工具栏 */}
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setOnlyActive((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium transition ${
                onlyActive
                  ? "bg-emerald-500 text-white"
                  : "bg-slate-100/85 text-slate-700 hover:bg-slate-200/80 dark:bg-white/10 dark:text-slate-200"
              }`}
            >
              <span
                className={`size-1.5 rounded-full ${
                  onlyActive ? "bg-white" : "bg-emerald-500 animate-pulse"
                }`}
              />
              仅看活跃 ({activeCount})
            </button>

            {FILTER_TABS.map((tab) => {
              const active = category === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setCategory(tab.id)}
                  className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition ${
                    active
                      ? "bg-sky-600 text-white"
                      : "bg-slate-100/85 text-slate-700 hover:bg-slate-200/80 dark:bg-white/10 dark:text-slate-200"
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2">
            <div className="w-44">
              <GlassInput
                type="text"
                size="sm"
                className="w-full! min-w-0 text-xs"
                placeholder="搜索原因、软件包或命令…"
                value={search}
                onValueChange={setSearch}
                clearable={false}
              />
            </div>
            <GlassButton size="sm" onClick={() => void fetchList()} disabled={loading}>
              {loading ? "刷新中…" : "刷新"}
            </GlassButton>
            <GlassButton size="sm" onClick={() => void handleClearHistory()} disabled={clearing}>
              清空历史
            </GlassButton>
          </div>
        </div>

        {/* 双栏主体：左侧会话列表 + 右侧只读实时往来查看器 */}
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
          <div className="flex h-[54vh] flex-col gap-1.5 overflow-y-auto rounded-2xl border border-black/8 bg-slate-100/60 p-2 lg:col-span-5 dark:border-white/10 dark:bg-white/[0.03]">
            {items.length === 0 ? (
              <div className="flex flex-1 items-center justify-center p-6 text-center text-xs opacity-60">
                {loading ? "正在加载会话记录…" : "暂无符合条件的 SSH 会话记录"}
              </div>
            ) : (
              items.map((item) => {
                const selected = item.id === selectedId;
                const badge = statusBadgeMeta(item.status);
                const metaPills = buildMetadataPills(item);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSelectedId(item.id)}
                    className={`flex flex-col gap-1.5 rounded-xl border p-2.5 text-left transition ${
                      selected
                        ? "border-sky-500/50 bg-sky-500/12"
                        : "border-transparent bg-white/70 hover:bg-white dark:bg-white/[0.04] dark:hover:bg-white/[0.08]"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 flex-wrap items-center gap-1">
                        {item.status === "active" ? (
                          <span className="size-2 shrink-0 animate-pulse rounded-full bg-emerald-500" />
                        ) : null}
                        <span className="rounded-md bg-black/[0.06] px-1.5 py-0.5 text-[10px] font-medium dark:bg-white/10">
                          {CATEGORY_LABELS[item.category] ?? item.category}
                        </span>
                        {metaPills.map((pill) => (
                          <span
                            key={`${pill.label}-${pill.cls}`}
                            title={pill.title}
                            className={`max-w-[120px] truncate rounded-md px-1.5 py-0.5 text-[10px] font-medium ${pill.cls}`}
                          >
                            {pill.label}
                          </span>
                        ))}
                      </div>
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${badge.cls}`}
                      >
                        {badge.label}
                      </span>
                    </div>

                    <div className="line-clamp-2 text-xs font-medium leading-snug">
                      {item.reason}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 font-mono text-[10px] opacity-60">
                      <span>{formatTime(item.startedAt)}</span>
                      <span>
                        {formatDuration(item.durationMs)} · {formatBytes(item.transcriptBytes)}
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>

          {/* 右侧：只读实时查看 / 历史回放 */}
          <div className="flex h-[54vh] flex-col overflow-hidden rounded-2xl border border-black/10 bg-[#0b1020] text-slate-100 lg:col-span-7 dark:border-white/12">
            {detail ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-white/[0.03] px-3.5 py-2.5">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-xs font-semibold text-white">
                        {detail.reason}
                      </span>
                      {liveConnected ? (
                        <GlassBadge tint={0.78} className="bg-emerald-500 text-white">
                          LIVE · 只读实时流
                        </GlassBadge>
                      ) : (
                        <span className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] text-slate-300">
                          只读回放
                        </span>
                      )}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-[10px] text-slate-400">
                      <span>模块: {CATEGORY_LABELS[detail.category] ?? detail.category}</span>
                      <span>性质: {detail.kind === "task" ? "任务" : "持久会话"}</span>
                      <span>开始: {formatTime(detail.startedAt)}</span>
                      {detail.exitCode !== undefined && detail.exitCode !== null ? (
                        <span>exit={detail.exitCode}</span>
                      ) : null}
                      {detail.metadata?.adapter ? (
                        <span className="text-indigo-300">适配器: {detail.metadata.adapter}</span>
                      ) : null}
                      {detail.metadata?.packageName ? (
                        <span className="text-sky-300">软件包: {detail.metadata.packageName}</span>
                      ) : null}
                      {detail.metadata?.filePath ? (
                        <span className="truncate text-cyan-300">
                          路径: {detail.metadata.filePath}
                        </span>
                      ) : null}
                      {detail.proxyUrl ? (
                        <span className="text-violet-300">代理: {detail.proxyUrl}</span>
                      ) : (
                        <span>代理: 未启用</span>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {detail.status === "active" && detail.cancellable ? (
                      <button
                        type="button"
                        disabled={cancellingId === detail.id}
                        onClick={() => void handleCancelActivity(detail)}
                        className="rounded-lg bg-rose-600/90 px-2.5 py-1 text-[11px] font-medium text-white transition hover:bg-rose-500 disabled:opacity-50"
                      >
                        {cancellingId === detail.id
                          ? "终止中…"
                          : detail.kind === "task"
                            ? "强制终止任务"
                            : "断开会话"}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => setAutoFollow((v) => !v)}
                      className={`rounded-lg px-2 py-1 text-[11px] transition ${
                        autoFollow
                          ? "bg-sky-500/25 text-sky-200"
                          : "bg-white/10 text-slate-300 hover:bg-white/15"
                      }`}
                    >
                      {autoFollow ? "自动滚底: 开" : "自动滚底: 关"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCopyTranscript()}
                      className="rounded-lg bg-white/10 px-2 py-1 text-[11px] text-slate-200 transition hover:bg-white/15"
                    >
                      {copied ? "已复制" : "复制"}
                    </button>
                  </div>
                </div>

                <pre
                  ref={logBoxRef}
                  className="flex-1 overflow-auto p-3.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-all text-slate-200 select-text"
                >
                  {transcript || "(暂无往来输出内容)"}
                </pre>
              </>
            ) : (
              <div className="flex flex-1 items-center justify-center p-6 text-xs text-slate-400">
                从左侧选择一条 SSH 会话，即可实时只读查看或回放完整信息来往。
              </div>
            )}
          </div>
        </div>
      </div>
    </DraggableGlassDialog>
  );
}
