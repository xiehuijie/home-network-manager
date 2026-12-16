"use client";

import { useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";

export type FloatingWindowStatus = "running" | "ready" | "success" | "error" | "closed";

export type FloatingWindowRect = {
  x: number;
  y: number;
  width: number;
  height: number;
  zIndex: number;
  minimized: boolean;
  maximized: boolean;
};

type FloatingWindowFrameProps = {
  id: string;
  title: string;
  subtitle?: string;
  status: FloatingWindowStatus;
  rect: FloatingWindowRect;
  isFocused: boolean;
  allowClose?: boolean;
  closeTitle?: string;
  extraTitleActions?: ReactNode;
  children: ReactNode;
  onFocus: (id: string) => void;
  onUpdateRect: (
    id: string,
    patch: Partial<Pick<FloatingWindowRect, "x" | "y" | "width" | "height">>,
  ) => void;
  onToggleMinimize: (id: string) => void;
  onToggleMaximize: (id: string) => void;
  onClose: (id: string) => void;
};

const MIN_WIDTH = 420;
const MIN_HEIGHT = 280;

function statusDotClass(status: FloatingWindowStatus): string {
  switch (status) {
    case "ready":
    case "success":
      return "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.75)]";
    case "running":
      return "bg-sky-400 animate-pulse shadow-[0_0_8px_rgba(56,189,248,0.8)]";
    case "error":
      return "bg-rose-400 shadow-[0_0_8px_rgba(251,113,133,0.75)]";
    case "closed":
      return "bg-slate-500";
  }
}

export function FloatingWindowFrame({
  id,
  title,
  subtitle,
  status,
  rect,
  isFocused,
  allowClose = true,
  closeTitle = "关闭窗口",
  extraTitleActions,
  children,
  onFocus,
  onUpdateRect,
  onToggleMinimize,
  onToggleMaximize,
  onClose,
}: FloatingWindowFrameProps) {
  const [dragging, setDragging] = useState(false);
  const [resizing, setResizing] = useState(false);

  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);

  const resizeRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originW: number;
    originH: number;
  } | null>(null);

  function handleTitlePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    if ((event.target as HTMLElement).closest("button")) return;
    onFocus(id);
    if (rect.maximized) return;

    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: rect.x,
      originY: rect.y,
    };
    setDragging(true);
  }

  function handleTitlePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const state = dragRef.current;
    if (!state || state.pointerId !== event.pointerId) return;

    const rawX = state.originX + (event.clientX - state.startX);
    const rawY = state.originY + (event.clientY - state.startY);

    const maxX = Math.max(0, window.innerWidth - 160);
    const maxY = Math.max(0, window.innerHeight - 64);
    const minX = -(rect.width - 160);

    onUpdateRect(id, {
      x: Math.max(minX, Math.min(maxX, rawX)),
      y: Math.max(8, Math.min(maxY, rawY)),
    });
  }

  function handleTitlePointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    const state = dragRef.current;
    if (!state || state.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    dragRef.current = null;
    setDragging(false);
  }

  function handleResizePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || rect.maximized) return;
    event.stopPropagation();
    onFocus(id);

    event.currentTarget.setPointerCapture(event.pointerId);
    resizeRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originW: rect.width,
      originH: rect.height,
    };
    setResizing(true);
  }

  function handleResizePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const state = resizeRef.current;
    if (!state || state.pointerId !== event.pointerId) return;

    const nextW = Math.max(
      MIN_WIDTH,
      Math.min(window.innerWidth - 24, state.originW + (event.clientX - state.startX)),
    );
    const nextH = Math.max(
      MIN_HEIGHT,
      Math.min(window.innerHeight - 40, state.originH + (event.clientY - state.startY)),
    );

    onUpdateRect(id, { width: nextW, height: nextH });
  }

  function handleResizePointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    const state = resizeRef.current;
    if (!state || state.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    resizeRef.current = null;
    setResizing(false);
  }

  const isVisible = !rect.minimized;

  return (
    <div
      role="dialog"
      data-glass-skip=""
      aria-label={title}
      onPointerDown={() => onFocus(id)}
      style={
        rect.maximized
          ? {
              left: 12,
              top: 12,
              width: "calc(100vw - 24px)",
              height: "calc(100dvh - 96px)",
              zIndex: rect.zIndex,
            }
          : {
              left: rect.x,
              top: rect.y,
              width: rect.width,
              height: rect.height,
              zIndex: rect.zIndex,
            }
      }
      className={`fixed flex flex-col overflow-hidden rounded-2xl border bg-[#0b1120]/94 text-slate-100 backdrop-blur-xl transition-[opacity,transform,box-shadow] duration-200 ${
        isVisible
          ? "pointer-events-auto scale-100 opacity-100"
          : "pointer-events-none scale-95 opacity-0"
      } ${
        isFocused
          ? "border-sky-400/45 shadow-[0_24px_70px_rgba(2,6,23,0.58),0_0_0_1px_rgba(56,189,248,0.22)]"
          : "border-white/15 shadow-[0_16px_45px_rgba(2,6,23,0.42)]"
      } ${dragging || resizing ? "select-none transition-none" : ""}`}
    >
      {/* 可拖动标题栏 */}
      <div
        onPointerDown={handleTitlePointerDown}
        onPointerMove={handleTitlePointerMove}
        onPointerUp={handleTitlePointerUp}
        onPointerCancel={handleTitlePointerUp}
        onDoubleClick={() => onToggleMaximize(id)}
        className={`flex h-10 shrink-0 select-none items-center justify-between gap-3 border-b border-white/10 bg-slate-900/90 px-3.5 ${
          rect.maximized ? "cursor-default" : dragging ? "cursor-grabbing" : "cursor-grab"
        }`}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <span className={`size-2.5 shrink-0 rounded-full ${statusDotClass(status)}`} />
          <span className="truncate text-xs font-semibold tracking-tight text-slate-100">
            {title}
          </span>
          {subtitle ? (
            <span className="hidden truncate font-mono text-[11px] text-slate-400 sm:inline">
              {subtitle}
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {extraTitleActions}

          <button
            type="button"
            title="最小化到 Dock 栏"
            onClick={() => onToggleMinimize(id)}
            className="inline-flex size-7 items-center justify-center rounded-lg text-slate-300 transition hover:bg-white/10 hover:text-white"
          >
            <svg
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              className="size-3.5"
            >
              <path d="M3 8.5h10" strokeLinecap="round" />
            </svg>
          </button>

          <button
            type="button"
            title={rect.maximized ? "还原窗口大小" : "最大化窗口"}
            onClick={() => onToggleMaximize(id)}
            className="inline-flex size-7 items-center justify-center rounded-lg text-slate-300 transition hover:bg-white/10 hover:text-white"
          >
            {rect.maximized ? (
              <svg
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
                className="size-3.5"
              >
                <rect x="4.5" y="5.5" width="7" height="7" rx="1.2" />
                <path d="M6.5 5.5V4.2a1 1 0 0 1 1-1h4.3a1 1 0 0 1 1 1v4.3a1 1 0 0 1-1 1h-1.3" />
              </svg>
            ) : (
              <svg
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
                className="size-3.5"
              >
                <rect x="3.5" y="3.5" width="9" height="9" rx="1.5" />
              </svg>
            )}
          </button>

          <button
            type="button"
            disabled={!allowClose}
            title={allowClose ? closeTitle : "任务执行中，完成后可关闭"}
            onClick={() => {
              if (allowClose) onClose(id);
            }}
            className="inline-flex size-7 items-center justify-center rounded-lg text-slate-300 transition hover:bg-rose-500/80 hover:text-white disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-transparent"
          >
            <svg
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              className="size-3.5"
            >
              <path d="m4 4 8 8M12 4l-8 8" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      </div>

      {/* 内容区（拖拽或缩放窗口时临时屏蔽内部 iframe 捕获指针事件，保证丝滑跟手） */}
      <div
        className={`min-h-0 flex-1 overflow-hidden ${dragging || resizing ? "pointer-events-none select-none" : ""}`}
      >
        {children}
      </div>

      {/* 右下角自由缩放手柄 */}
      {!rect.maximized ? (
        <div
          onPointerDown={handleResizePointerDown}
          onPointerMove={handleResizePointerMove}
          onPointerUp={handleResizePointerUp}
          onPointerCancel={handleResizePointerUp}
          title="拖拽调整窗口大小"
          className="absolute right-0 bottom-0 z-20 flex size-5 cursor-nwse-resize items-end justify-end p-1 text-slate-500 transition hover:text-sky-400"
        >
          <svg
            viewBox="0 0 12 12"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
            className="size-3"
          >
            <path d="M10 3 3 10M10 7 7 10" strokeLinecap="round" />
          </svg>
        </div>
      ) : null}
    </div>
  );
}
