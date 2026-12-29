"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import {
  FloatingWindowFrame,
  type FloatingWindowRect,
  type FloatingWindowStatus,
} from "./floating-window-frame";

export type ServicePreviewTarget = {
  /** 窗口标题，例如「DDNS-Go Web 管理 · 长兴」 */
  title: string;
  /** 可选自定义副标题；未指定时自动显示实际工作模式（内网直连 / 泛域名安全隧道） */
  subtitle?: string;
  /** 内网反向代理注册表记录 ID，优先于下面的显式目标字段 */
  lanServiceId?: string;
  /** 按来源标识按需注册并打开（幂等，重复打开不会产生新记录） */
  lanServiceOriginKey?: string;
  /** 配合 lanServiceOriginKey 注册时使用的服务名称 */
  lanServiceName?: string;
  /** 服务在远端主机上的真实绑定地址，用于推导上游解析策略 */
  bindHost?: string;
  /** 查询参数（不含前导 ?），覆盖注册表记录里的默认值 */
  query?: string;
  /** 转发方式：ssh = 通过目标主机 SSH 隧道访问本机端口；direct = 后端直接访问内网 IP:Port */
  mode?: "ssh" | "direct";
  /** mode=ssh 时的目标主机 ID */
  hostId?: string;
  /** 目标地址（ssh 模式默认 127.0.0.1；direct 模式为内网 IP/域名） */
  targetHost?: string;
  /** 目标端口；走注册表时可省略，由记录里的端口决定 */
  targetPort?: number;
  /** 协议（默认 http） */
  scheme?: "http" | "https";
  /** 初始访问路径（默认 "/"） */
  initialPath?: string;
};

export type PreviewWindowState = FloatingWindowRect & {
  id: string;
  targetKey: string;
  target: ServicePreviewTarget;
};

type ServicePreviewWindowProps = {
  win: PreviewWindowState;
  isFocused: boolean;
  onFocus: (id: string) => void;
  onUpdateRect: (
    id: string,
    patch: Partial<Pick<FloatingWindowRect, "x" | "y" | "width" | "height">>,
  ) => void;
  onToggleMinimize: (id: string) => void;
  onToggleMaximize: (id: string) => void;
  onClose: (id: string) => void;
};

/**
 * 悬浮桌面式内网服务预览窗口：
 * - 复用 FloatingWindowFrame，与 SSH 终端窗口拥有完全一致的拖拽、缩放、双击最大化、最大化锁定与 Dock 最小化能力
 * - HTTPS + 域名访问时自动签发泛域名子域票据并经由 3001 端口隧道透传（含 WebSocket）
 * - 内网 IP + 端口访问时直接直连目标内网服务，无需代理与鉴权
 */
export function ServicePreviewWindow({
  win,
  isFocused,
  onFocus,
  onUpdateRect,
  onToggleMinimize,
  onToggleMaximize,
  onClose,
}: ServicePreviewWindowProps) {
  const { target } = win;
  const [connecting, setConnecting] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [displayUrl, setDisplayUrl] = useState<string | null>(null);
  const [resolvedSubtitle, setResolvedSubtitle] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [iframeLoaded, setIframeLoaded] = useState(false);
  const activeTokenRef = useRef<string | null>(null);

  const initSession = useCallback(async (t: ServicePreviewTarget) => {
    setConnecting(true);
    setError(null);
    setIframeLoaded(false);

    try {
      const res = await fetch("/api/preview/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: t.title,
          lanServiceId: t.lanServiceId,
          lanServiceOriginKey: t.lanServiceOriginKey,
          lanServiceName: t.lanServiceName,
          bindHost: t.bindHost,
          query: t.query,
          mode: t.mode,
          hostId: t.hostId,
          targetHost: t.targetHost,
          targetPort: t.targetPort,
          scheme: t.scheme,
          initialPath: t.initialPath,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        deliveryMode?: "subdomain" | "direct-lan";
        token?: string;
        previewUrl?: string;
        displayUrl?: string;
        subtitle?: string;
        error?: string;
      } | null;

      if (!res.ok || !data?.ok || !data.previewUrl) {
        setError(data?.error ?? "无法创建内网服务预览连接。");
        setPreviewUrl(null);
        setDisplayUrl(null);
        return;
      }

      activeTokenRef.current = data.token ?? null;
      setPreviewUrl(data.previewUrl);
      setDisplayUrl(data.displayUrl ?? data.previewUrl);
      setResolvedSubtitle(data.subtitle ?? null);
      setReloadNonce((n) => n + 1);
    } catch {
      setError("请求预览入口时发生网络错误。");
      setPreviewUrl(null);
      setDisplayUrl(null);
    } finally {
      setConnecting(false);
    }
  }, []);

  useEffect(() => {
    void initSession(target);
  }, [target, initSession]);

  const handleClose = useCallback(
    (id: string) => {
      // 不在关闭浮窗时销毁后端代理会话，确保用户在独立标签页打开该内网服务后可持续访问
      activeTokenRef.current = null;
      onClose(id);
    },
    [onClose],
  );

  const subtitle = resolvedSubtitle ?? target.subtitle ?? "正在初始化预览连接…";

  const frameStatus: FloatingWindowStatus = error
    ? "error"
    : connecting || !iframeLoaded
      ? "running"
      : "ready";

  const openTargetUrl = displayUrl ?? previewUrl;

  return (
    <FloatingWindowFrame
      id={win.id}
      title={target.title}
      subtitle={subtitle}
      status={frameStatus}
      rect={win}
      isFocused={isFocused}
      closeTitle="关闭内网服务预览窗口"
      onFocus={onFocus}
      onUpdateRect={onUpdateRect}
      onToggleMinimize={onToggleMinimize}
      onToggleMaximize={onToggleMaximize}
      onClose={handleClose}
      extraTitleActions={
        <>
          <button
            type="button"
            title="刷新页面"
            disabled={connecting}
            onClick={() => void initSession(target)}
            className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-slate-300 transition hover:bg-white/10 hover:text-white disabled:cursor-not-allowed disabled:opacity-35"
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 20 20"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
              className={`size-3.5 ${connecting ? "animate-spin" : ""}`}
            >
              <path d="M16.5 10a6.5 6.5 0 1 1-1.6-4.27" />
              <path d="M16.5 3.5v3.2h-3.2" />
            </svg>
          </button>

          {openTargetUrl ? (
            <button
              type="button"
              title="在新标签页打开"
              onClick={() => {
                // 浮窗 iframe 加载完成后子域鉴权 Cookie 已种下，直接打开无参数的干净 URL；
                // 若尚未完成加载，则通过一次性票据 URL 跳转并在服务端 302 剥离参数
                const targetUrl =
                  iframeLoaded && displayUrl ? displayUrl : (previewUrl ?? openTargetUrl);
                window.open(targetUrl, "_blank", "noopener,noreferrer");
              }}
              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-slate-300 transition hover:bg-white/10 hover:text-white"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="size-3.5"
              >
                <path d="M9.5 2.5h4v4" />
                <path d="M6.5 9.5 13.5 2.5" />
                <path d="M12.5 9v3.5a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1H7" />
              </svg>
            </button>
          ) : null}
        </>
      }
    >
      {error ? (
        <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-slate-950 p-8 text-center text-slate-200">
          <p className="max-w-md text-sm font-medium text-rose-400">{error}</p>
          <button
            type="button"
            onClick={() => void initSession(target)}
            className="cursor-pointer rounded-lg bg-sky-600 px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-sky-500"
          >
            重试连接
          </button>
        </div>
      ) : (
        <div className="relative h-full w-full bg-white dark:bg-slate-950">
          {(connecting || !iframeLoaded) && (
            <div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-2.5 bg-white/88 backdrop-blur-sm dark:bg-slate-950/88">
              <span className="size-6 animate-spin rounded-full border-2 border-sky-500/30 border-t-sky-500" />
              <span className="text-xs text-slate-600 dark:text-slate-300">
                {connecting ? "正在初始化预览通道…" : "正在加载目标服务页面…"}
              </span>
            </div>
          )}

          {previewUrl ? (
            <iframe
              key={`${previewUrl}-${reloadNonce}`}
              src={previewUrl}
              title={target.title}
              onLoad={() => setIframeLoaded(true)}
              className="h-full w-full border-0 bg-white"
            />
          ) : null}
        </div>
      )}
    </FloatingWindowFrame>
  );
}
