"use client";

import { GlassBadge, GlassButton } from "@home-network/liquid-glass";
import { useCallback, useEffect, useMemo, useState } from "react";

import type {
  ConfigDiffPlan,
  DiffLine,
  FileDiffStatus,
  HostConfigDiffResult,
  HostFileDiff,
} from "@/lib/deploy/config-diff";

import { DraggableGlassDialog } from "./draggable-glass-dialog";

export type ConfigDiffDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 拉取差分计划的接口地址，如 /api/mesh/deploy/diff */
  diffEndpoint: string;
  /** 可选的目标主机 ID 列表 */
  hostIds?: string[];
  title: string;
  subtitle?: string;
  /** 外部是否正在下发中 */
  deploying?: boolean;
  /** 用户确认下发时的回调 */
  onConfirmDeploy: () => void | Promise<void>;
};

type ViewMode = "split" | "unified";

type DisplayDiffItem =
  | { kind: "line"; line: DiffLine }
  | { kind: "folded"; count: number; id: string };

type SplitRow =
  | {
      kind: "pair";
      left?: { lineNo?: number; text: string; type: "context" | "removed" };
      right?: { lineNo?: number; text: string; type: "context" | "added" };
    }
  | { kind: "folded"; count: number; id: string };

function statusBadgeInfo(status: FileDiffStatus): {
  label: string;
  badgeClass: string;
  dotClass: string;
} {
  switch (status) {
    case "added":
      return {
        label: "新建",
        badgeClass: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
        dotClass: "bg-emerald-500",
      };
    case "modified":
      return {
        label: "修改",
        badgeClass: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
        dotClass: "bg-amber-500",
      };
    case "unchanged":
      return {
        label: "无变更",
        badgeClass: "bg-slate-500/15 text-slate-600 dark:text-slate-300",
        dotClass: "bg-slate-400",
      };
    case "error":
      return {
        label: "读取失败",
        badgeClass: "bg-rose-500/15 text-rose-700 dark:text-rose-300",
        dotClass: "bg-rose-500",
      };
  }
}

/**
 * 将完整的 DiffLine 列表按需折叠长段未变更上下文（保留变更前后各 3 行）。
 */
function buildDisplayItems(lines: DiffLine[], onlyChanges: boolean): DisplayDiffItem[] {
  if (!onlyChanges) {
    return lines.map((line) => ({ kind: "line", line }));
  }

  const contextRadius = 3;
  const keep = new Uint8Array(lines.length);
  let hasChange = false;

  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].type !== "context") {
      hasChange = true;
      const start = Math.max(0, i - contextRadius);
      const end = Math.min(lines.length - 1, i + contextRadius);
      for (let k = start; k <= end; k += 1) {
        keep[k] = 1;
      }
    }
  }

  if (!hasChange) {
    return lines.map((line) => ({ kind: "line", line }));
  }

  const items: DisplayDiffItem[] = [];
  let idx = 0;
  while (idx < lines.length) {
    if (keep[idx]) {
      items.push({ kind: "line", line: lines[idx] });
      idx += 1;
    } else {
      const start = idx;
      while (idx < lines.length && !keep[idx]) {
        idx += 1;
      }
      const hiddenCount = idx - start;
      if (hiddenCount <= 2) {
        for (let k = start; k < idx; k += 1) {
          items.push({ kind: "line", line: lines[k] });
        }
      } else {
        items.push({ kind: "folded", count: hiddenCount, id: `fold-${start}-${idx}` });
      }
    }
  }

  return items;
}

/**
 * 将 DisplayDiffItem 转换为左右分栏（Split）对齐行。
 */
function buildSplitRows(items: DisplayDiffItem[]): SplitRow[] {
  const rows: SplitRow[] = [];
  let i = 0;

  while (i < items.length) {
    const cur = items[i];
    if (cur.kind === "folded") {
      rows.push({ kind: "folded", count: cur.count, id: cur.id });
      i += 1;
      continue;
    }

    if (cur.line.type === "context") {
      rows.push({
        kind: "pair",
        left: { lineNo: cur.line.oldLine, text: cur.line.text, type: "context" },
        right: { lineNo: cur.line.newLine, text: cur.line.text, type: "context" },
      });
      i += 1;
      continue;
    }

    // 收集连续的 removed 与 added 块并配对显示
    const removed: DiffLine[] = [];
    const added: DiffLine[] = [];
    while (i < items.length && items[i].kind === "line") {
      const l = (items[i] as { kind: "line"; line: DiffLine }).line;
      if (l.type === "removed") {
        removed.push(l);
        i += 1;
      } else if (l.type === "added") {
        added.push(l);
        i += 1;
      } else {
        break;
      }
    }

    const maxLen = Math.max(removed.length, added.length);
    for (let k = 0; k < maxLen; k += 1) {
      const r = removed[k];
      const a = added[k];
      rows.push({
        kind: "pair",
        left: r ? { lineNo: r.oldLine, text: r.text, type: "removed" } : undefined,
        right: a ? { lineNo: a.newLine, text: a.text, type: "added" } : undefined,
      });
    }
  }

  return rows;
}

export function ConfigDiffDialog({
  open,
  onOpenChange,
  diffEndpoint,
  hostIds,
  title,
  subtitle,
  deploying = false,
  onConfirmDeploy,
}: ConfigDiffDialogProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [plan, setPlan] = useState<ConfigDiffPlan | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>("split");
  const [onlyChanges, setOnlyChanges] = useState(true);

  const hostIdsKey = useMemo(() => (hostIds ? hostIds.join(",") : ""), [hostIds]);

  const fetchDiffPlan = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(diffEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(hostIds && hostIds.length > 0 ? { hostIds } : {}),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        plan?: ConfigDiffPlan;
        error?: string;
      };
      if (!res.ok || !data.ok || !data.plan) {
        throw new Error(data.error ?? "拉取配置差分失败");
      }
      setPlan(data.plan);

      // 自动选中首个有变更的文件；若均无变更则选中首个文件
      let firstChangedKey: string | null = null;
      let firstAnyKey: string | null = null;
      for (const host of data.plan.hosts) {
        for (const file of host.files) {
          const key = `${host.hostId}::${file.path}`;
          if (!firstAnyKey) firstAnyKey = key;
          if (
            !firstChangedKey &&
            (file.status === "added" || file.status === "modified" || file.status === "error")
          ) {
            firstChangedKey = key;
          }
        }
      }
      setSelectedKey(firstChangedKey ?? firstAnyKey);
    } catch (err) {
      setError(err instanceof Error ? err.message : "拉取配置差分失败");
      setPlan(null);
      setSelectedKey(null);
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [diffEndpoint, hostIdsKey]);

  useEffect(() => {
    if (open) {
      void fetchDiffPlan();
    }
  }, [open, fetchDiffPlan]);

  const selectedEntry = useMemo<{ host: HostConfigDiffResult; file: HostFileDiff } | null>(() => {
    if (!plan || !selectedKey) return null;
    for (const host of plan.hosts) {
      for (const file of host.files) {
        if (`${host.hostId}::${file.path}` === selectedKey) {
          return { host, file };
        }
      }
    }
    return null;
  }, [plan, selectedKey]);

  const displayItems = useMemo(() => {
    if (!selectedEntry) return [];
    const shouldFold = onlyChanges && selectedEntry.file.status === "modified";
    return buildDisplayItems(selectedEntry.file.lines, shouldFold);
  }, [selectedEntry, onlyChanges]);

  const splitRows = useMemo(() => {
    if (viewMode !== "split") return [];
    return buildSplitRows(displayItems);
  }, [displayItems, viewMode]);

  const failedHostCount = useMemo(
    () => (plan ? plan.hosts.filter((h) => !h.ok).length : 0),
    [plan],
  );

  const handleConfirm = async () => {
    onOpenChange(false);
    await onConfirmDeploy();
  };

  return (
    <DraggableGlassDialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      subtitle={subtitle ?? "在正式写入目标主机前，比对远端当前文件内容与本次即将下发的配置差异。"}
      widthClassName="w-[min(96vw,78rem)]"
      maxHeightClassName="max-h-[88vh]"
      bodyClassName="flex flex-col gap-3 overflow-hidden px-5 py-4"
      titleExtra={
        plan ? (
          <GlassBadge
            className={
              plan.totalChangedFiles > 0
                ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
            }
          >
            {plan.totalChangedFiles > 0
              ? `${plan.totalChangedFiles}/${plan.totalFiles} 个文件有变更`
              : `全部 ${plan.totalFiles} 个文件无差异`}
          </GlassBadge>
        ) : null
      }
      headerActions={
        <GlassButton size="sm" onClick={() => void fetchDiffPlan()} disabled={loading || deploying}>
          {loading ? "比对中…" : "重新比对"}
        </GlassButton>
      }
      footer={
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-slate-500 dark:text-slate-400">
            {loading ? (
              "正在通过 SSH 读取各目标节点当前配置文件…"
            ) : error ? (
              <span className="text-rose-600 dark:text-rose-400">{error}</span>
            ) : plan ? (
              <span>
                共检查 <strong>{plan.hosts.length}</strong> 台主机、
                <strong>{plan.totalFiles}</strong> 个目标文件
                {plan.totalChangedFiles > 0 ? (
                  <>
                    ，其中{" "}
                    <strong className="text-amber-600 dark:text-amber-400">
                      {plan.totalChangedFiles}
                    </strong>{" "}
                    个文件将被新建或修改
                  </>
                ) : (
                  "，远端配置与预期一致（继续下发将校验并重载服务）"
                )}
                {failedHostCount > 0 ? (
                  <span className="ml-1.5 text-rose-600 dark:text-rose-400">
                    · {failedHostCount} 台主机读取失败
                  </span>
                ) : null}
              </span>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            <GlassButton size="sm" onClick={() => onOpenChange(false)}>
              取消
            </GlassButton>
            <GlassButton
              size="sm"
              material="tinted"
              className="bg-sky-600 text-white"
              disabled={loading || deploying}
              onClick={() => void handleConfirm()}
            >
              {deploying ? "下发中…" : "确认下发配置"}
            </GlassButton>
          </div>
        </div>
      }
    >
      {/* 工具栏：视图模式切换与上下文折叠 */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200/80 bg-slate-100/75 px-3 py-2 dark:border-white/10 dark:bg-white/[0.04]">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setViewMode("split")}
            className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
              viewMode === "split"
                ? "bg-sky-500/15 text-sky-700 ring-1 ring-sky-500/30 dark:text-sky-300"
                : "text-slate-600 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-white/10"
            }`}
          >
            左右对比 (Split)
          </button>
          <button
            type="button"
            onClick={() => setViewMode("unified")}
            className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
              viewMode === "unified"
                ? "bg-sky-500/15 text-sky-700 ring-1 ring-sky-500/30 dark:text-sky-300"
                : "text-slate-600 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-white/10"
            }`}
          >
            统一差分 (Unified)
          </button>
        </div>

        <label className="flex cursor-pointer items-center gap-1.5 text-xs text-slate-600 select-none dark:text-slate-300">
          <input
            type="checkbox"
            checked={onlyChanges}
            onChange={(e) => setOnlyChanges(e.target.checked)}
            className="h-3.5 w-3.5 rounded border-slate-300 accent-sky-500"
          />
          折叠长段未变更内容（仅看变更上下文）
        </label>
      </div>

      {/* 主体双栏区 */}
      {loading ? (
        <div className="flex h-[54vh] flex-col items-center justify-center gap-2 rounded-xl border border-slate-200/80 bg-slate-50/70 text-sm text-slate-500 dark:border-white/10 dark:bg-slate-950/40 dark:text-slate-400">
          <span className="inline-block h-5 w-5 animate-spin rounded-full border-2 border-sky-500 border-t-transparent" />
          <span>正在连接目标主机读取现有配置文件并计算差分…</span>
        </div>
      ) : error ? (
        <div className="flex h-[40vh] flex-col items-center justify-center gap-3 rounded-xl border border-rose-300/60 bg-rose-50/70 p-6 text-center dark:border-rose-500/30 dark:bg-rose-950/20">
          <p className="text-sm font-medium text-rose-700 dark:text-rose-300">{error}</p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            你可以点击「重新比对」重试，或直接点击「确认下发配置」尝试执行下发。
          </p>
        </div>
      ) : plan ? (
        <div className="grid h-[58vh] min-h-[360px] grid-cols-1 gap-3 overflow-hidden lg:grid-cols-[270px_minmax(0,1fr)]">
          {/* 左侧：主机与文件变更树 */}
          <div className="flex flex-col gap-2.5 overflow-y-auto rounded-xl border border-slate-200/80 bg-slate-50/80 p-2.5 dark:border-white/10 dark:bg-slate-950/40">
            {plan.hosts.map((host) => (
              <div key={host.hostId} className="space-y-1">
                <div className="flex items-center justify-between px-1.5 py-1">
                  <span className="truncate text-xs font-semibold text-slate-700 dark:text-slate-200">
                    {host.hostName}
                  </span>
                  {host.ok ? (
                    <span className="shrink-0 text-[11px] text-slate-500 dark:text-slate-400">
                      {host.changedCount > 0 ? `${host.changedCount} 处变更` : "无变更"}
                    </span>
                  ) : (
                    <span className="shrink-0 text-[11px] text-rose-600 dark:text-rose-400">
                      读取失败
                    </span>
                  )}
                </div>

                {host.files.map((file) => {
                  const key = `${host.hostId}::${file.path}`;
                  const isSelected = key === selectedKey;
                  const badge = statusBadgeInfo(file.status);
                  const fileName = file.path.split("/").at(-1) ?? file.path;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setSelectedKey(key)}
                      className={`w-full rounded-lg border px-2.5 py-2 text-left transition ${
                        isSelected
                          ? "border-sky-400/70 bg-sky-500/10 shadow-xs dark:border-sky-400/50 dark:bg-sky-500/15"
                          : "border-transparent bg-white/70 hover:border-slate-200 hover:bg-white dark:bg-white/[0.03] dark:hover:border-white/10 dark:hover:bg-white/[0.06]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className={`h-2 w-2 shrink-0 rounded-full ${badge.dotClass}`} />
                          <span className="truncate font-mono text-xs font-medium text-slate-800 dark:text-slate-100">
                            {fileName}
                          </span>
                        </div>
                        <span className="shrink-0 text-[10px] font-medium text-slate-500 dark:text-slate-400">
                          {badge.label}
                        </span>
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[10px] text-slate-400 dark:text-slate-500">
                        {file.path}
                      </div>
                      {file.status === "added" || file.status === "modified" ? (
                        <div className="mt-1 flex items-center gap-2 font-mono text-[10px]">
                          {file.addedLines > 0 ? (
                            <span className="text-emerald-600 dark:text-emerald-400">
                              +{file.addedLines}
                            </span>
                          ) : null}
                          {file.removedLines > 0 ? (
                            <span className="text-rose-600 dark:text-rose-400">
                              -{file.removedLines}
                            </span>
                          ) : null}
                        </div>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>

          {/* 右侧：文件差分详情 */}
          <div className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-slate-200/80 bg-white/90 dark:border-white/10 dark:bg-slate-950/70">
            {selectedEntry ? (
              <>
                {/* 文件头信息 */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 bg-slate-100/75 px-3.5 py-2.5 dark:border-white/10 dark:bg-white/[0.04]">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-slate-800 dark:text-slate-100">
                        {selectedEntry.file.path}
                      </span>
                      <GlassBadge className={statusBadgeInfo(selectedEntry.file.status).badgeClass}>
                        {statusBadgeInfo(selectedEntry.file.status).label}
                      </GlassBadge>
                      {selectedEntry.file.sensitive ? (
                        <GlassBadge className="bg-slate-500/15 text-slate-600 dark:text-slate-300">
                          已脱敏
                        </GlassBadge>
                      ) : null}
                    </div>
                    <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                      主机：{selectedEntry.host.hostName}
                      {selectedEntry.file.description ? ` · ${selectedEntry.file.description}` : ""}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 font-mono text-xs">
                    <span className="text-emerald-600 dark:text-emerald-400">
                      +{selectedEntry.file.addedLines}
                    </span>
                    <span className="text-rose-600 dark:text-rose-400">
                      -{selectedEntry.file.removedLines}
                    </span>
                  </div>
                </div>

                {/* 错误提示条 */}
                {selectedEntry.file.status === "error" && selectedEntry.file.error ? (
                  <div className="border-b border-rose-300/60 bg-rose-50/80 px-3.5 py-2 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-950/30 dark:text-rose-300">
                    无法读取远端当前文件：{selectedEntry.file.error}。下方仅预览即将下发的目标内容。
                  </div>
                ) : null}

                {/* 无变更提示条 */}
                {selectedEntry.file.status === "unchanged" ? (
                  <div className="border-b border-emerald-300/50 bg-emerald-50/70 px-3.5 py-1.5 text-xs text-emerald-700 dark:border-emerald-500/20 dark:bg-emerald-950/25 dark:text-emerald-300">
                    远端文件内容与本次即将下发的配置完全一致，无行级差异。
                  </div>
                ) : null}

                {/* Split 模式的列标题 */}
                {viewMode === "split" ? (
                  <div className="grid grid-cols-2 border-b border-slate-200/80 bg-slate-50/90 text-[11px] font-medium text-slate-500 dark:border-white/10 dark:bg-slate-900/80 dark:text-slate-400">
                    <div className="border-r border-slate-200/80 px-3 py-1.5 dark:border-white/10">
                      远端当前内容{selectedEntry.file.oldExists ? "" : "（文件不存在）"}
                    </div>
                    <div className="px-3 py-1.5">即将下发内容</div>
                  </div>
                ) : null}

                {/* 差分正文滚动区 */}
                <div className="flex-1 overflow-auto font-mono text-[12px] leading-5">
                  {viewMode === "split" ? (
                    <div className="min-w-[640px]">
                      {splitRows.map((row, idx) => {
                        if (row.kind === "folded") {
                          return (
                            <div
                              key={row.id}
                              className="border-y border-slate-200/70 bg-slate-100/80 px-3 py-1 text-center text-[11px] text-slate-500 dark:border-white/10 dark:bg-slate-900/70 dark:text-slate-400"
                            >
                              ⋯ 已折叠 {row.count} 行未变更内容 ⋯
                            </div>
                          );
                        }

                        const leftBg =
                          row.left?.type === "removed"
                            ? "bg-rose-500/12 text-rose-900 dark:bg-rose-500/18 dark:text-rose-200"
                            : row.left
                              ? "text-slate-700 dark:text-slate-300"
                              : "bg-slate-100/60 dark:bg-white/[0.02]";
                        const rightBg =
                          row.right?.type === "added"
                            ? "bg-emerald-500/12 text-emerald-900 dark:bg-emerald-500/18 dark:text-emerald-200"
                            : row.right
                              ? "text-slate-700 dark:text-slate-300"
                              : "bg-slate-100/60 dark:bg-white/[0.02]";

                        return (
                          <div
                            key={idx}
                            className="grid grid-cols-2 border-b border-slate-100/80 dark:border-white/[0.03]"
                          >
                            <div
                              className={`flex min-w-0 border-r border-slate-200/80 dark:border-white/10 ${leftBg}`}
                            >
                              <span className="w-10 shrink-0 select-none px-1.5 text-right text-[11px] text-slate-400 dark:text-slate-500">
                                {row.left?.lineNo ?? ""}
                              </span>
                              <span className="w-4 shrink-0 select-none text-center font-bold opacity-70">
                                {row.left?.type === "removed" ? "-" : " "}
                              </span>
                              <span className="min-w-0 flex-1 whitespace-pre-wrap break-all pr-2">
                                {row.left?.text ?? ""}
                              </span>
                            </div>

                            <div className={`flex min-w-0 ${rightBg}`}>
                              <span className="w-10 shrink-0 select-none px-1.5 text-right text-[11px] text-slate-400 dark:text-slate-500">
                                {row.right?.lineNo ?? ""}
                              </span>
                              <span className="w-4 shrink-0 select-none text-center font-bold opacity-70">
                                {row.right?.type === "added" ? "+" : " "}
                              </span>
                              <span className="min-w-0 flex-1 whitespace-pre-wrap break-all pr-2">
                                {row.right?.text ?? ""}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="min-w-[520px]">
                      {displayItems.map((item, idx) => {
                        if (item.kind === "folded") {
                          return (
                            <div
                              key={item.id}
                              className="border-y border-slate-200/70 bg-slate-100/80 px-3 py-1 text-center text-[11px] text-slate-500 dark:border-white/10 dark:bg-slate-900/70 dark:text-slate-400"
                            >
                              ⋯ 已折叠 {item.count} 行未变更内容 ⋯
                            </div>
                          );
                        }
                        const l = item.line;
                        const rowCls =
                          l.type === "added"
                            ? "bg-emerald-500/12 text-emerald-900 dark:bg-emerald-500/18 dark:text-emerald-200"
                            : l.type === "removed"
                              ? "bg-rose-500/12 text-rose-900 dark:bg-rose-500/18 dark:text-rose-200"
                              : "text-slate-700 dark:text-slate-300";
                        return (
                          <div
                            key={idx}
                            className={`flex border-b border-slate-100/80 dark:border-white/[0.03] ${rowCls}`}
                          >
                            <span className="w-10 shrink-0 select-none px-1.5 text-right text-[11px] text-slate-400 dark:text-slate-500">
                              {l.oldLine ?? ""}
                            </span>
                            <span className="w-10 shrink-0 select-none border-r border-slate-200/70 px-1.5 text-right text-[11px] text-slate-400 dark:border-white/10 dark:text-slate-500">
                              {l.newLine ?? ""}
                            </span>
                            <span className="w-5 shrink-0 select-none text-center font-bold opacity-75">
                              {l.type === "added" ? "+" : l.type === "removed" ? "-" : " "}
                            </span>
                            <span className="min-w-0 flex-1 whitespace-pre-wrap break-all pr-3">
                              {l.text}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="flex h-full items-center justify-center text-xs text-slate-400">
                请从左侧选择要查看的文件
              </div>
            )}
          </div>
        </div>
      ) : null}
    </DraggableGlassDialog>
  );
}
