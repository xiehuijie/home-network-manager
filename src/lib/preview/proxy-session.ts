import { randomBytes } from "node:crypto";

export type PreviewProxyMode = "ssh" | "direct";
export type PreviewProxyScheme = "http" | "https";

export type PreviewProxySessionInput = {
  title: string;
  mode: PreviewProxyMode;
  /** SSH 隧道模式必填：用于建立 forwardOut 的主机 ID */
  hostId?: string;
  /** 目标主机地址（SSH 模式默认 127.0.0.1） */
  targetHost?: string;
  /** 目标端口（如 ddns-go 的 9876） */
  targetPort: number;
  scheme?: PreviewProxyScheme;
  /** 初始路径，默认 "/" */
  initialPath?: string;
};

export type PreviewProxySession = {
  token: string;
  title: string;
  mode: PreviewProxyMode;
  hostId?: string;
  targetHost: string;
  targetPort: number;
  scheme: PreviewProxyScheme;
  initialPath: string;
  createdAt: number;
  lastAccessedAt: number;
};

const SESSION_TTL_MS = 2 * 60 * 60 * 1000; // 2 小时无访问自动过期

declare global {
  var __hncPreviewProxySessions: Map<string, PreviewProxySession> | undefined;
}

function getSessionStore(): Map<string, PreviewProxySession> {
  if (!globalThis.__hncPreviewProxySessions) {
    globalThis.__hncPreviewProxySessions = new Map();
  }
  return globalThis.__hncPreviewProxySessions;
}

function pruneExpiredSessions(now = Date.now()): void {
  const store = getSessionStore();
  for (const [token, session] of store.entries()) {
    if (now - session.lastAccessedAt > SESSION_TTL_MS) {
      store.delete(token);
    }
  }
}

function normalizeInitialPath(raw?: string): string {
  const trimmed = (raw ?? "/").trim();
  if (!trimmed) return "/";
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

export function createOrReusePreviewSession(input: PreviewProxySessionInput): {
  session: PreviewProxySession;
  previewUrl: string;
} {
  const now = Date.now();
  pruneExpiredSessions(now);

  const mode: PreviewProxyMode = input.mode;
  const hostId = mode === "ssh" ? input.hostId?.trim() : undefined;
  if (mode === "ssh" && !hostId) {
    throw new Error("SSH 隧道预览模式缺少目标主机 ID。");
  }

  const targetHost = (input.targetHost?.trim() || (mode === "ssh" ? "127.0.0.1" : "")).trim();
  if (!targetHost) {
    throw new Error("缺少目标服务主机地址。");
  }

  const targetPort = Math.trunc(input.targetPort);
  if (!Number.isFinite(targetPort) || targetPort < 1 || targetPort > 65535) {
    throw new Error("目标服务端口无效（需为 1-65535）。");
  }

  const scheme: PreviewProxyScheme = input.scheme === "https" ? "https" : "http";
  const initialPath = normalizeInitialPath(input.initialPath);
  const title = input.title.trim() || `${targetHost}:${targetPort}`;

  const store = getSessionStore();
  // 复用相同目标的活跃会话，避免同页重复打开产生大量孤立 token（同时保留登录态 Cookie）
  for (const existing of store.values()) {
    if (
      existing.mode === mode &&
      existing.hostId === hostId &&
      existing.targetHost === targetHost &&
      existing.targetPort === targetPort &&
      existing.scheme === scheme
    ) {
      existing.title = title;
      existing.initialPath = initialPath;
      existing.lastAccessedAt = now;
      return {
        session: existing,
        previewUrl: `/api/preview/${existing.token}${initialPath}`,
      };
    }
  }

  const token = `pv_${randomBytes(9).toString("hex")}`;
  const session: PreviewProxySession = {
    token,
    title,
    mode,
    hostId,
    targetHost,
    targetPort,
    scheme,
    initialPath,
    createdAt: now,
    lastAccessedAt: now,
  };
  store.set(token, session);

  return {
    session,
    previewUrl: `/api/preview/${token}${initialPath}`,
  };
}

export function getPreviewSession(token: string): PreviewProxySession | null {
  const now = Date.now();
  pruneExpiredSessions(now);
  const session = getSessionStore().get(token);
  if (!session) return null;
  session.lastAccessedAt = now;
  return session;
}

export function deletePreviewSession(token: string): void {
  getSessionStore().delete(token);
}
