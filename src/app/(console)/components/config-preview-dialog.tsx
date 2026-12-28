"use client";

import { GlassButton } from "@home-network/liquid-glass";
import { useEffect, useState, type ReactNode } from "react";

import type { ConfigFileSnapshot } from "@/lib/deploy/history-types";

import { DraggableGlassDialog } from "./draggable-glass-dialog";

type ConfigFileViewerProps = {
  files: ConfigFileSnapshot[];
  emptyText?: string;
  maxHeightClassName?: string;
};

/**
 * 统一的多文件只读配置预览器，供【预览配置弹窗】与【下发记录弹窗】共用。
 */
export function ConfigFileViewer({
  files,
  emptyText = "当前无可预览的配置文件。",
  maxHeightClassName = "max-h-[58vh]",
}: ConfigFileViewerProps) {
  const [selectedId, setSelectedId] = useState<string>(files[0]?.id ?? "");
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    if (files.length === 0) {
      setSelectedId("");
      return;
    }
    setSelectedId((prev) => (files.some((f) => f.id === prev) ? prev : files[0]!.id));
  }, [files]);

  if (files.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-black/12 p-8 text-center text-xs opacity-60 dark:border-white/15">
        {emptyText}
      </div>
    );
  }

  const active = files.find((f) => f.id === selectedId) ?? files[0]!;
  const lineCount = active.content ? active.content.split(/\r?\n/).length : 0;
  const byteSize = new Blob([active.content]).size;
  const sizeLabel = byteSize >= 1024 ? `${(byteSize / 1024).toFixed(1)} KB` : `${byteSize} B`;

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(active.content);
      setCopiedId(active.id);
      setTimeout(() => setCopiedId((cur) => (cur === active.id ? null : cur)), 1800);
    } catch {
      // ignore
    }
  }

  function handleDownload() {
    const filename = active.path.split("/").filter(Boolean).pop() || `${active.label}.conf`;
    const blob = new Blob([active.content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="flex flex-col gap-3">
      {/* 多文件切换标签 */}
      {files.length > 1 ? (
        <div className="flex flex-wrap gap-1.5">
          {files.map((file) => {
            const isSelected = file.id === active.id;
            return (
              <button
                key={file.id}
                type="button"
                onClick={() => setSelectedId(file.id)}
                className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                  isSelected
                    ? "bg-sky-600 text-white shadow-sm"
                    : "border border-black/10 bg-black/[0.03] opacity-75 hover:opacity-100 dark:border-white/12 dark:bg-white/[0.05]"
                }`}
              >
                {file.hostName ? `${file.hostName} · ${file.label}` : file.label}
              </button>
            );
          })}
        </div>
      ) : null}

      {/* 文件元信息与操作栏 */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-black/8 bg-black/[0.025] px-3.5 py-2 text-xs dark:border-white/10 dark:bg-white/[0.04]">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="truncate font-mono font-medium">{active.path}</span>
          <span className="rounded-md bg-black/6 px-1.5 py-0.5 font-mono text-[10px] uppercase opacity-70 dark:bg-white/10">
            {active.language}
          </span>
          <span className="font-mono text-[11px] opacity-55">
            {lineCount} 行 · {sizeLabel}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <GlassButton size="sm" onClick={() => void handleCopy()}>
            {copiedId === active.id ? "已复制" : "复制配置"}
          </GlassButton>
          <GlassButton size="sm" onClick={handleDownload}>
            下载文件
          </GlassButton>
        </div>
      </div>

      {/* 代码内容区 */}
      <pre
        className={`${maxHeightClassName} overflow-auto rounded-2xl border border-black/10 bg-slate-950/92 p-4 font-mono text-xs leading-relaxed whitespace-pre text-slate-100 select-text dark:border-white/10`}
      >
        {active.content || "# (配置文件为空)"}
      </pre>
    </div>
  );
}

type ConfigPreviewDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title?: string;
  subtitle?: string;
  files: ConfigFileSnapshot[];
  emptyText?: string;
  headerSlot?: ReactNode;
};

export function ConfigPreviewDialog({
  open,
  onOpenChange,
  title = "预览配置",
  subtitle,
  files,
  emptyText,
  headerSlot,
}: ConfigPreviewDialogProps) {
  return (
    <DraggableGlassDialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      subtitle={subtitle}
      widthClassName="w-[min(96vw,68rem)]"
      maxHeightClassName="max-h-[88vh]"
    >
      <div className="flex flex-col gap-4">
        {headerSlot}
        <ConfigFileViewer files={files} emptyText={emptyText} />
      </div>
    </DraggableGlassDialog>
  );
}
