"use client";

import { GlassButton } from "@home-network/liquid-glass";
import { useCallback, useEffect, useState } from "react";

import { DraggableGlassDialog } from "./draggable-glass-dialog";

export type ServicePreviewTarget = {
  /** 弹窗标题，例如「DDNS-Go Web 管理 · 长兴」 */
  title: string;
  /** 可选副标题，例如远端地址说明 */
  subtitle?: string;
  /** 转发方式：ssh 通过目标主机 SSH 隧道直连；direct 由 Node 后端直接 HTTP(S) 访问 */
  mode: "ssh" | "direct";
  /** mode === "ssh" 时必填的 SSH 主机 ID */
  hostId?: string;
  /** 目标主机地址，SSH 模式下默认 "127.0.0.1" */
  targetHost?: string;
  /** 目标服务端口 */
  targetPort: number;
  /** 上游协议，默认 "http" */
  scheme?: "http" | "https";
  /** 初始路径，默认 "/" */
  initialPath?: string;
};

export type ServicePreviewDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  target: ServicePreviewTarget | null;
};

/**
 * 全站通用的服务 Web 预览弹窗：
 * - 自动向 Node 后端申请同域代理会话（`/api/preview/<token>/`）
 * - 支持通过 SSH 隧道安全转发远端主机 `127.0.0.1:<port>` 或直接转发内网 HTTP(S) 服务
 * - 基于 DraggableGlassDialog，支持拖拽、全屏切换、刷新与新标签页打开
 */
export function ServicePreviewDialog({ open, onOpenChange, target }: ServicePreviewDialogProps) {
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [iframeLoaded, setIframeLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [maximized, setMaximized] = useState(false);

  const initSession = useCallback(async (t: ServicePreviewTarget) => {
    setConnecting(true);
    setIframeLoaded(false);
    setError(null);
    setPreviewUrl(null);
    try {
      const res = await fetch("/api/preview/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: t.title,
          mode: t.mode,
          hostId: t.hostId,
          targetHost: t.targetHost ?? (t.mode === "ssh" ? "127.0.0.1" : undefined),
          targetPort: t.targetPort,
          scheme: t.scheme ?? "http",
          initialPath: t.initialPath ?? "/",
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        previewUrl?: string;
        error?: string;
      } | null;

      if (!res.ok || !data?.ok || !data.previewUrl) {
        setError(data?.error ?? "创建服务预览代理会话失败。");
        return;
      }
      setPreviewUrl(data.previewUrl);
      setReloadNonce((n) => n + 1);
    } catch {
      setError("请求预览代理接口时发生网络错误。");
    } finally {
      setConnecting(false);
    }
  }, []);

  useEffect(() => {
    if (open && target) {
      void initSession(target);
    } else if (!open) {
      setMaximized(false);
    }
  }, [open, target, initSession]);

  const defaultSubtitle = target
    ? (target.subtitle ??
      `Node 后端同域转发 · ${target.mode === "ssh" ? "SSH 隧道 " : ""}${target.scheme ?? "http"}://${target.targetHost ?? "127.0.0.1"}:${target.targetPort}${target.initialPath ?? "/"}`)
    : undefined;

  return (
    <DraggableGlassDialog
      open={open}
      onOpenChange={onOpenChange}
      title={target?.title ?? "服务 Web 预览"}
      subtitle={defaultSubtitle}
      widthClassName={maximized ? "w-[96vw]" : "w-[min(94vw,74rem)]"}
      maxHeightClassName={maximized ? "h-[92vh]" : "h-[min(86vh,52rem)]"}
      bodyClassName="relative flex flex-col overflow-hidden p-0"
      headerActions={
        <>
          <GlassButton
            size="sm"
            disabled={!previewUrl || connecting}
            onClick={() => {
              setIframeLoaded(false);
              setReloadNonce((n) => n + 1);
            }}
          >
            刷新
          </GlassButton>
          <GlassButton size="sm" onClick={() => setMaximized((v) => !v)}>
            {maximized ? "还原" : "放大"}
          </GlassButton>
          {previewUrl ? (
            <GlassButton
              size="sm"
              onClick={() => window.open(previewUrl, "_blank", "noopener,noreferrer")}
            >
              新标签页
            </GlassButton>
          ) : null}
        </>
      }
    >
      {error ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
          <p className="max-w-md text-sm font-medium text-rose-600 dark:text-rose-300">{error}</p>
          {target ? (
            <GlassButton size="sm" onClick={() => void initSession(target)}>
              重试连接
            </GlassButton>
          ) : null}
        </div>
      ) : (
        <div className="relative flex-1 bg-white dark:bg-slate-950">
          {(connecting || !iframeLoaded) && (
            <div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-2.5 bg-white/85 backdrop-blur-sm dark:bg-slate-950/85">
              <span className="size-6 animate-spin rounded-full border-2 border-sky-500/30 border-t-sky-500" />
              <span className="text-xs opacity-70">
                {connecting ? "正在建立 Node 后端转发通道…" : "正在加载目标服务页面…"}
              </span>
            </div>
          )}

          {previewUrl ? (
            <iframe
              key={`${previewUrl}-${reloadNonce}`}
              src={previewUrl}
              title={target?.title ?? "服务 Web 预览"}
              onLoad={() => setIframeLoaded(true)}
              className="h-full w-full border-0 bg-white"
            />
          ) : null}
        </div>
      )}
    </DraggableGlassDialog>
  );
}
