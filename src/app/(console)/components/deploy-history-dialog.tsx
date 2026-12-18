"use client";

import { GlassTabs } from "@home-network/liquid-glass";
import { useEffect, useState } from "react";

import type { DeployHistoryEntry } from "@/lib/deploy/history-types";

import { ConfigFileViewer } from "./config-preview-dialog";
import { DraggableGlassDialog } from "./draggable-glass-dialog";

type DeployHistoryDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  subtitle?: string;
  history: DeployHistoryEntry[];
};

function formatDateTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  return new Date(ts).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

export function DeployHistoryDialog({
  open,
  onOpenChange,
  title,
  subtitle,
  history,
}: DeployHistoryDialogProps) {
  const [selectedId, setSelectedId] = useState<string>(history[0]?.id ?? "");
  const [detailTab, setDetailTab] = useState<"results" | "files">("results");

  useEffect(() => {
    if (open) {
      setSelectedId((prev) =>
        history.some((item) => item.id === prev) ? prev : (history[0]?.id ?? ""),
      );
      setDetailTab("results");
    }
  }, [open, history]);

  const active = history.find((item) => item.id === selectedId) ?? history[0] ?? null;

  return (
    <DraggableGlassDialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      subtitle={
        subtitle ??
        (history.length > 0
          ? `共归档最近 ${history.length} 次配置下发记录与配置文件快照`
          : "暂无下发记录")
      }
      widthClassName="w-[min(96vw,74rem)]"
      maxHeightClassName="max-h-[90vh]"
      bodyClassName="p-0"
    >
      {history.length === 0 ? (
        <div className="p-12 text-center text-xs opacity-60">
          尚未执行过配置下发。执行下发后，每次结果、终端日志与当时下发的完整配置文件都会自动归档在此处。
        </div>
      ) : (
        <div className="flex min-h-[60vh] flex-col md:flex-row">
          {/* 左侧：历次下发时间线 */}
          <aside className="flex max-h-48 shrink-0 flex-col gap-1.5 overflow-y-auto border-b border-black/8 bg-black/[0.02] p-3 md:max-h-[72vh] md:w-64 md:border-r md:border-b-0 dark:border-white/10 dark:bg-white/[0.02]">
            {history.map((entry, idx) => {
              const isSelected = entry.id === active?.id;
              const okCount = entry.nodeResults.filter((r) => r.ok).length;
              const totalCount = entry.nodeResults.length;
              return (
                <button
                  key={entry.id}
                  type="button"
                  onClick={() => setSelectedId(entry.id)}
                  className={`flex flex-col gap-1 rounded-xl border p-2.5 text-left text-xs transition ${
                    isSelected
                      ? "border-sky-500/50 bg-sky-600 text-white shadow-sm"
                      : "border-transparent hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[11px] font-semibold">
                      {formatDateTime(entry.deployedAt)}
                    </span>
                    <span
                      className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                        isSelected
                          ? "bg-white/20 text-white"
                          : entry.overallOk
                            ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                            : "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                      }`}
                    >
                      {entry.overallOk
                        ? `成功 ${okCount}/${totalCount}`
                        : `异常 ${okCount}/${totalCount}`}
                    </span>
                  </div>
                  <div
                    className={`truncate text-[11px] ${
                      isSelected ? "text-white/85" : "opacity-65"
                    }`}
                  >
                    {idx === 0 ? "最新 · " : ""}
                    {entry.summary}
                  </div>
                </button>
              );
            })}
          </aside>

          {/* 右侧：执行结果与当时配置文件 */}
          <section className="flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-5">
            {active ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                          active.overallOk
                            ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                            : "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                        }`}
                      >
                        <span
                          className={`size-1.5 rounded-full ${
                            active.overallOk ? "bg-emerald-500" : "bg-rose-500"
                          }`}
                        />
                        {active.overallOk ? "全部节点下发成功" : "部分或全部节点失败"}
                      </span>
                      <span className="font-mono text-xs opacity-65">
                        {formatDateTime(active.deployedAt)}
                      </span>
                    </div>
                    <p className="mt-1 text-xs opacity-75">{active.summary}</p>
                  </div>

                  <GlassTabs
                    aria-label="下发详情视图"
                    size="sm"
                    value={detailTab}
                    onValueChange={(v) => setDetailTab(v as "results" | "files")}
                    options={[
                      { value: "results", label: `执行结果 (${active.nodeResults.length})` },
                      { value: "files", label: `当时配置文件 (${active.files.length})` },
                    ]}
                  />
                </div>

                {detailTab === "results" ? (
                  <div className="flex flex-col gap-3">
                    {active.nodeResults.map((node) => {
                      const combinedOutput = [node.stdout, node.stderr]
                        .filter((s) => Boolean(s && s.trim()))
                        .join("\n--- stderr ---\n");
                      return (
                        <div
                          key={`${active.id}-${node.hostId}`}
                          className="rounded-2xl border border-black/10 bg-white/50 p-3.5 text-xs dark:border-white/10 dark:bg-white/[0.03]"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <span className="font-semibold">{node.hostName}</span>
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                  node.ok
                                    ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                                    : "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                                }`}
                              >
                                {node.ok ? "成功" : "失败"}
                              </span>
                            </div>
                            <span className="font-mono text-[11px] opacity-60">
                              {node.exitCode !== undefined && node.exitCode !== null
                                ? `exit ${node.exitCode}`
                                : ""}
                              {node.durationMs !== undefined ? ` · ${node.durationMs}ms` : ""}
                            </span>
                          </div>

                          {node.error ? (
                            <p className="mt-1.5 text-rose-600 dark:text-rose-300">{node.error}</p>
                          ) : null}

                          {combinedOutput ? (
                            <pre className="mt-2.5 max-h-48 overflow-auto rounded-xl bg-slate-950/90 p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-slate-200 select-text">
                              {combinedOutput}
                            </pre>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <ConfigFileViewer
                    files={active.files}
                    emptyText="该条历史记录未包含配置文件快照。"
                    maxHeightClassName="max-h-[50vh]"
                  />
                )}
              </>
            ) : null}
          </section>
        </div>
      )}
    </DraggableGlassDialog>
  );
}
