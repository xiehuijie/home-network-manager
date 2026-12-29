"use client";

import { GlassButton } from "@home-network/liquid-glass";
import { COHESION, getGlassEngine } from "@home-network/liquid-glass/engine";
import {
  GlassDialog,
  GlassDialogContent,
  GlassDialogTitle,
} from "@home-network/liquid-glass/glass-dialog";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

let openDialogCount = 0;
let restoreCohesionTimer: ReturnType<typeof setTimeout> | null = null;

function suspendGlassCohesion() {
  if (restoreCohesionTimer !== null) {
    clearTimeout(restoreCohesionTimer);
    restoreCohesionTimer = null;
  }
  openDialogCount += 1;
  if (COHESION.on) {
    COHESION.on = false;
    getGlassEngine()?.wake();
  }
}

function releaseGlassCohesion() {
  openDialogCount = Math.max(0, openDialogCount - 1);
  if (openDialogCount > 0) return;
  if (restoreCohesionTimer !== null) {
    clearTimeout(restoreCohesionTimer);
  }
  // 等弹窗关闭过渡动画（约 150ms）结束后再恢复内聚融合，避免退场瞬间闪现跨层粘连
  restoreCohesionTimer = setTimeout(() => {
    restoreCohesionTimer = null;
    if (openDialogCount === 0 && !COHESION.on) {
      COHESION.on = true;
      getGlassEngine()?.wake();
    }
  }, 200);
}

export type DraggableGlassDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  subtitle?: ReactNode;
  /** 紧跟标题的补充徽章或标签 */
  titleExtra?: ReactNode;
  /** 标题栏右侧、关闭按钮左侧的额外操作按钮 */
  headerActions?: ReactNode;
  /** 可选固定底部栏 */
  footer?: ReactNode;
  /** 弹窗宽度类名，默认 w-[min(92vw,38rem)] */
  widthClassName?: string;
  /** 内容区最大高度，默认 max-h-[84vh] */
  maxHeightClassName?: string;
  /** 内容区自定义样式类名 */
  bodyClassName?: string;
  /** 是否显示右上角默认「关闭」按钮，默认 true */
  showCloseButton?: boolean;
  /** 是否在标题栏提供最大化/还原切换按钮，默认 false（不影响其它弹窗） */
  maximizable?: boolean;
  children?: ReactNode;
};

/**
 * 全站共通的可拖动液态玻璃弹窗组件：
 * - 常驻挂载 GlassDialog 以保留关闭动画
 * - 拖拽顶部标题栏即可在视口内自由移动，重新打开时自动复位居中
 * - 统一紧凑内边距与紧贴右侧边缘的内容滚动条
 * - 可选 maximizable：展开为近全屏尺寸，再点击还原
 */
export function DraggableGlassDialog({
  open,
  onOpenChange,
  title,
  subtitle,
  titleExtra,
  headerActions,
  footer,
  widthClassName = "w-[min(92vw,38rem)]",
  maxHeightClassName = "max-h-[84vh]",
  bodyClassName = "px-5 py-4",
  showCloseButton = true,
  maximizable = false,
  children,
}: DraggableGlassDialogProps) {
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);

  useEffect(() => {
    if (open) {
      setOffset({ x: 0, y: 0 });
      setDragging(false);
      setMaximized(false);
      dragRef.current = null;
    }
  }, [open]);

  useIsomorphicLayoutEffect(() => {
    if (!open) return;
    suspendGlassCohesion();
    return () => {
      releaseGlassCohesion();
    };
  }, [open]);

  const handleHeaderPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if (maximized) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, a, input, select, textarea, [data-no-drag='true']")) {
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originX: offset.x,
      originY: offset.y,
    };
    setDragging(true);
  };

  const handleHeaderPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const state = dragRef.current;
    if (!state || state.pointerId !== e.pointerId) return;
    setOffset({
      x: state.originX + (e.clientX - state.startX),
      y: state.originY + (e.clientY - state.startY),
    });
  };

  const handleHeaderPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const state = dragRef.current;
    if (!state || state.pointerId !== e.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  return (
    <GlassDialog open={open} onOpenChange={onOpenChange}>
      <GlassDialogContent
        className={`${maximized ? "w-[min(98vw,100rem)]" : widthClassName} max-w-none! gap-0! px-0! pt-0! pb-0!`}
        style={{
          translate: maximized ? "0px 0px" : `${offset.x}px ${offset.y}px`,
        }}
      >
        <div
          className={`isolate flex w-full min-w-0 ${maximized ? "max-h-[94vh]" : maxHeightClassName} flex-col overflow-hidden rounded-[38px]`}
        >
          <div
            onPointerDown={handleHeaderPointerDown}
            onPointerMove={handleHeaderPointerMove}
            onPointerUp={handleHeaderPointerUp}
            onPointerCancel={handleHeaderPointerUp}
            className={`flex shrink-0 select-none items-center justify-between gap-3 border-b border-slate-900/10 px-5 py-4 dark:border-white/10 ${
              maximized ? "cursor-default" : dragging ? "cursor-grabbing" : "cursor-grab"
            }`}
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <svg
                aria-hidden="true"
                viewBox="0 0 16 16"
                fill="currentColor"
                className="size-3.5 shrink-0 opacity-40"
              >
                <circle cx="5" cy="4" r="1.2" />
                <circle cx="11" cy="4" r="1.2" />
                <circle cx="5" cy="8" r="1.2" />
                <circle cx="11" cy="8" r="1.2" />
                <circle cx="5" cy="12" r="1.2" />
                <circle cx="11" cy="12" r="1.2" />
              </svg>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <GlassDialogTitle className="truncate text-base font-semibold">
                    {title}
                  </GlassDialogTitle>
                  {titleExtra}
                </div>
                {subtitle ? (
                  <div className="mt-0.5 truncate text-xs opacity-60">{subtitle}</div>
                ) : null}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-2" data-no-drag="true">
              {headerActions}
              {maximizable ? (
                <GlassButton
                  size="sm"
                  onClick={() => {
                    setMaximized((prev) => !prev);
                    setOffset({ x: 0, y: 0 });
                  }}
                  title={maximized ? "还原弹窗大小" : "最大化弹窗"}
                >
                  {maximized ? "还原" : "最大化"}
                </GlassButton>
              ) : null}
              {showCloseButton ? (
                <GlassButton size="sm" onClick={() => onOpenChange(false)}>
                  关闭
                </GlassButton>
              ) : null}
            </div>
          </div>

          <div
            className={`min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto ${bodyClassName}`}
          >
            {children}
          </div>

          {footer ? (
            <div className="shrink-0 border-t border-slate-900/10 px-5 py-3.5 dark:border-white/10">
              {footer}
            </div>
          ) : null}
        </div>
      </GlassDialogContent>
    </GlassDialog>
  );
}
