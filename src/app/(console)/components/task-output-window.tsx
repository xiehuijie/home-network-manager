"use client";

import "@xterm/xterm/css/xterm.css";

import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { useEffect, useRef, useState } from "react";

import type { SoftwareTaskKind } from "@/lib/software/task-manager";

import { confirmAction } from "./console-feedback";
import { FloatingWindowFrame, type FloatingWindowRect } from "./floating-window-frame";

export type TaskWindowState = FloatingWindowRect & {
  id: string;
  kind?: SoftwareTaskKind;
  hostId: string;
  hostName: string;
  title: string;
  status: "running" | "success" | "error";
  output: string;
  exitCode: number | null;
  startedAt: number;
  finishedAt?: number;
};

type TaskOutputWindowProps = {
  win: TaskWindowState;
  isFocused: boolean;
  onFocus: (id: string) => void;
  onUpdateRect: (
    id: string,
    patch: Partial<Pick<FloatingWindowRect, "x" | "y" | "width" | "height">>,
  ) => void;
  onToggleMinimize: (id: string) => void;
  onToggleMaximize: (id: string) => void;
  onCancel?: (id: string) => void;
  onClose: (id: string) => void;
};

export function TaskOutputWindow({
  win,
  isFocused,
  onFocus,
  onUpdateRect,
  onToggleMinimize,
  onToggleMaximize,
  onCancel,
  onClose,
}: TaskOutputWindowProps) {
  const [cancelling, setCancelling] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const writtenRef = useRef<string>("");

  // 初始化只读 xterm.js 终端，原生支持 \r 进度条原地覆盖与 ANSI 色彩
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const terminal = new Terminal({
      disableStdin: true,
      cursorBlink: false,
      cursorInactiveStyle: "none",
      convertEol: true,
      fontSize: 12.5,
      lineHeight: 1.35,
      fontFamily:
        'var(--font-geist-mono), "JetBrains Mono", "Cascadia Mono", Consolas, Menlo, monospace',
      theme: {
        background: "#0b1120",
        foreground: "#e2e8f0",
        cursor: "#0b1120",
        selectionBackground: "rgba(56, 189, 248, 0.35)",
        black: "#1e293b",
        red: "#f87171",
        green: "#4ade80",
        yellow: "#facc15",
        blue: "#60a5fa",
        magenta: "#c084fc",
        cyan: "#22d3ee",
        white: "#f1f5f9",
      },
      scrollback: 5000,
    });

    const fitAddon = new FitAddon();
    terminal.loadAddon(fitAddon);
    terminal.open(container);
    terminalRef.current = terminal;
    fitAddonRef.current = fitAddon;
    writtenRef.current = "";

    const safeFit = () => {
      try {
        if (container.clientWidth > 0 && container.clientHeight > 0) {
          fitAddon.fit();
        }
      } catch {
        // ignore resize race
      }
    };

    safeFit();
    const ro = new ResizeObserver(safeFit);
    ro.observe(container);

    return () => {
      ro.disconnect();
      terminal.dispose();
      terminalRef.current = null;
      fitAddonRef.current = null;
      writtenRef.current = "";
    };
  }, []);

  // 增量写入输出流，支持 \r 覆盖刷新和快照重置
  useEffect(() => {
    const terminal = terminalRef.current;
    if (!terminal) return;

    const nextText = win.output || "正在连接主机并准备执行任务…\n";
    const prevText = writtenRef.current;

    if (nextText === prevText) return;

    if (prevText.length > 0 && nextText.startsWith(prevText)) {
      terminal.write(nextText.slice(prevText.length));
    } else {
      terminal.reset();
      terminal.write(nextText);
    }

    writtenRef.current = nextText;
    terminal.scrollToBottom();
  }, [win.output]);

  // 窗口恢复显示或最大化切换时重新适配列宽
  useEffect(() => {
    if (win.minimized) return;
    const raf = requestAnimationFrame(() => {
      try {
        fitAddonRef.current?.fit();
      } catch {
        // ignore
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [win.minimized, win.maximized, win.width, win.height]);

  const isRunning = win.status === "running";
  const durationText =
    win.finishedAt !== undefined
      ? `${((win.finishedAt - win.startedAt) / 1000).toFixed(1)}s`
      : "执行中…";

  return (
    <FloatingWindowFrame
      id={win.id}
      title={win.title}
      subtitle={`${win.hostName} · ${durationText}`}
      status={win.status}
      rect={win}
      isFocused={isFocused}
      allowClose={!isRunning}
      closeTitle="关闭任务窗口"
      onFocus={onFocus}
      onUpdateRect={onUpdateRect}
      onToggleMinimize={onToggleMinimize}
      onToggleMaximize={onToggleMaximize}
      onClose={onClose}
    >
      <div className="flex h-full flex-col bg-[#0b1120]">
        <div ref={containerRef} className="min-h-0 flex-1 overflow-hidden px-3 py-2.5" />

        <div className="flex shrink-0 items-center justify-between border-t border-white/10 bg-slate-900/70 px-4 py-2 text-[11px] text-slate-300">
          <span>
            {isRunning
              ? "正在实时接收远端输出（可最小化到 Dock 后台运行，或点击右侧强制终止）…"
              : win.status === "success"
                ? `任务执行成功 (exit ${win.exitCode ?? 0})`
                : win.exitCode === 130
                  ? "任务已被手动强制终止 (exit 130)"
                  : `任务执行失败 (exit ${win.exitCode ?? 1})`}
          </span>

          {isRunning ? (
            onCancel ? (
              <button
                type="button"
                disabled={cancelling}
                onClick={async () => {
                  if (
                    !(await confirmAction(`确定要强制终止正在执行的任务「${win.title}」吗？`, {
                      title: "强制终止任务",
                      confirmLabel: "强制终止",
                    }))
                  ) {
                    return;
                  }
                  setCancelling(true);
                  onCancel(win.id);
                }}
                className="rounded-lg bg-rose-600/90 px-2.5 py-1 text-xs font-medium text-white transition hover:bg-rose-500 disabled:opacity-50"
              >
                {cancelling ? "正在终止…" : "强制终止"}
              </button>
            ) : null
          ) : (
            <button
              type="button"
              onClick={() => onClose(win.id)}
              className="rounded-lg bg-white/10 px-2.5 py-1 text-xs font-medium text-white transition hover:bg-white/20"
            >
              关闭窗口
            </button>
          )}
        </div>
      </div>
    </FloatingWindowFrame>
  );
}
