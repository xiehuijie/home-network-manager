"use client";

import {
  GlassDialog,
  GlassDialogClose,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogTitle,
} from "@home-network/liquid-glass/glass-dialog";
import {
  GlassToaster,
  GlassToast,
  GlassToastAction,
  GlassToastClose,
  GlassToastDescription,
  GlassToastTitle,
  toast,
} from "@home-network/liquid-glass/glass-toast";
import { useEffect, useState } from "react";

export { toast };

/**
 * 高危通知：不自动消失（无倒计时进度条），保留到用户手动关闭。
 * 底层等价于 `toast.error(msg, { duration: Infinity })`。
 */
export function notifyCritical(
  message: string,
  options: { description?: string; variant?: "error" | "warning" } = {},
): string {
  const { description, variant = "error" } = options;
  const show = variant === "warning" ? toast.warning : toast.error;
  return show(message, { description, duration: Infinity });
}

/**
 * 通知底部的倒计时进度条：按 toast 自身 duration 线性收缩；
 * 指针悬停或焦点进入通知栈时暂停（与 UI-SDK 计时器的暂停规则一致），
 * 离开后由 CSS 动画继续。toast 被更新（version 变化）时整条重建、重新计时。
 */
function ToastCountdown({ durationMs, version }: { durationMs: number; version: number }) {
  return (
    <span
      key={version}
      aria-hidden
      className="pointer-events-none absolute inset-x-4 bottom-1 h-[3px] overflow-hidden rounded-full bg-current/10"
    >
      <span
        className="toast-countdown-bar block h-full w-full rounded-full bg-neutral-400/70 group-data-[type=success]/toast:bg-emerald-500/90 group-data-[type=info]/toast:bg-sky-500/90 group-data-[type=warning]/toast:bg-amber-400/90 group-data-[type=error]/toast:bg-red-500/90"
        style={{ animationDuration: `${durationMs}ms` }}
      />
    </span>
  );
}

export interface ConfirmActionOptions {
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** 危险操作使用红色破坏性按钮风格 */
  destructive?: boolean;
}

interface PendingConfirmRequest {
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  destructive: boolean;
  resolve: (confirmed: boolean) => void;
}

type ConfirmListener = (req: PendingConfirmRequest) => void;

const confirmListeners = new Set<ConfirmListener>();

/**
 * 全局液态玻璃风格异步确认弹窗，替代浏览器原生 `window.confirm()`。
 * 可在任意客户端事件回调中通过 `await confirmAction("...")` 直接调用。
 */
export function confirmAction(
  message: string,
  options: ConfirmActionOptions = {},
): Promise<boolean> {
  if (confirmListeners.size === 0) {
    // 兜底：若宿主尚未挂载则退化为原生 confirm
    if (typeof window !== "undefined") {
      return Promise.resolve(window.confirm(message));
    }
    return Promise.resolve(false);
  }

  return new Promise<boolean>((resolve) => {
    const req: PendingConfirmRequest = {
      title: options.title ?? "请确认操作",
      message,
      confirmLabel: options.confirmLabel ?? "确认",
      cancelLabel: options.cancelLabel ?? "取消",
      destructive: options.destructive ?? true,
      resolve,
    };
    for (const listener of confirmListeners) {
      listener(req);
      break;
    }
  });
}

/**
 * 挂载在控制台根布局的全局液态玻璃反馈宿主：
 * 1. 全局 `<GlassToaster />` 通知队列；
 * 2. 全局 `<GlassDialog alert>` 命令式确认弹窗队列。
 */
export function ConsoleFeedbackHost() {
  const [queue, setQueue] = useState<PendingConfirmRequest[]>([]);
  const current = queue[0] ?? null;

  useEffect(() => {
    const listener: ConfirmListener = (req) => {
      setQueue((prev) => [...prev, req]);
    };
    confirmListeners.add(listener);
    return () => {
      confirmListeners.delete(listener);
    };
  }, []);

  const settleCurrent = (confirmed: boolean) => {
    if (!current) return;
    current.resolve(confirmed);
    setQueue((prev) => prev.slice(1));
  };

  return (
    <>
      <GlassToaster
        title="系统通知"
        labels={{ less: "收起", clear: "清空" }}
        gather={false}
        side="top"
        align="end"
      >
        {(item) => (
          <GlassToast>
            <div className="flex min-w-0 flex-1 flex-col gap-0.5 py-0.5">
              <GlassToastTitle />
              <GlassToastDescription />
            </div>
            {item.cancel && (
              <GlassToastClose action={item.cancel.onCancel}>{item.cancel.label}</GlassToastClose>
            )}
            <GlassToastAction />
            {Number.isFinite(item.duration) && (
              <ToastCountdown durationMs={item.duration} version={item.version} />
            )}
          </GlassToast>
        )}
      </GlassToaster>

      <GlassDialog
        alert
        open={Boolean(current)}
        onOpenChange={(open) => {
          if (!open && current) {
            settleCurrent(false);
          }
        }}
      >
        <GlassDialogContent className="z-[95]">
          <GlassDialogTitle>{current?.title ?? "请确认操作"}</GlassDialogTitle>
          <GlassDialogDescription className="whitespace-pre-line">
            {current?.message ?? ""}
          </GlassDialogDescription>
          <GlassDialogFooter>
            <GlassDialogClose
              variant="quiet"
              onClick={() => {
                settleCurrent(false);
              }}
            >
              {current?.cancelLabel ?? "取消"}
            </GlassDialogClose>
            <GlassDialogClose
              variant={current?.destructive ? "destructive" : "solid"}
              onClick={() => {
                settleCurrent(true);
              }}
            >
              {current?.confirmLabel ?? "确认"}
            </GlassDialogClose>
          </GlassDialogFooter>
        </GlassDialogContent>
      </GlassDialog>
    </>
  );
}
