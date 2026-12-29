"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import type { SoftwareTaskInfo } from "@/lib/software/task-manager";
import type { SoftwareActionKind } from "@/lib/software/types";
import type { SshHostPublic, SshTerminalSessionInfo } from "@/lib/ssh/types";

import type { FloatingWindowRect, FloatingWindowStatus } from "./components/floating-window-frame";
import {
  ServicePreviewWindow,
  type PreviewWindowState,
  type ServicePreviewTarget,
} from "./components/service-preview-window";
import { TaskOutputWindow, type TaskWindowState } from "./components/task-output-window";
import { AiTerminalWindow } from "./ssh/ai-terminal-window";
import { FileManagerWindow, type FileManagerWindowState } from "./ssh/file-manager-window";
import { TerminalWindow, type TerminalWindowState } from "./ssh/terminal-window";

/**
 * 注册到 Dock 栏的统一窗口摘要：
 * 任何类型的桌面浮动窗口（终端、AI 终端、文件管理、内网服务预览、软件包任务等）都可通过此结构向 Dock 栏注册自身状态。
 */
export type DockWindowEntry = {
  id: string;
  kind: "terminal" | "ai-terminal" | "files" | "preview" | "task";
  title: string;
  status: FloatingWindowStatus;
  minimized: boolean;
  focused: boolean;
  /** 终端在非聚焦/最小化期间是否收到了新的未读输出 */
  hasUnreadOutput: boolean;
};

export type LaunchPackageTaskInput =
  | {
      kind: "software";
      hostId: string;
      hostName: string;
      title: string;
      softwareId: string;
      action: SoftwareActionKind;
      onFinished?: (ok: boolean) => void;
    }
  | {
      kind: "software-extra";
      hostId: string;
      hostName: string;
      title: string;
      softwareId: string;
      extraActionId: string;
      onFinished?: (ok: boolean) => void;
    }
  | {
      kind: "system";
      hostId: string;
      hostName: string;
      title: string;
      actionId: string;
      onFinished?: (ok: boolean) => void;
    }
  | {
      kind: "system-pkg";
      hostId: string;
      hostName: string;
      title: string;
      packageName: string;
      onFinished?: (ok: boolean) => void;
    }
  | {
      kind: "mesh-deploy" | "services-deploy" | "proxy-deploy";
      hostId?: string;
      hostName: string;
      title: string;
      hostIds?: string[];
      onFinished?: (ok: boolean) => void;
    };

type TerminalDesktopContextValue = {
  windows: TerminalWindowState[];
  fileWindows: FileManagerWindowState[];
  taskWindows: TaskWindowState[];
  previewWindows: PreviewWindowState[];
  dockWindows: DockWindowEntry[];
  focusedId: string | null;
  openingHostId: string | null;
  lastError: string | null;
  clearError: () => void;
  openHostTerminal: (
    host: SshHostPublic,
    options?: { mode?: "terminal" | "ai-terminal" },
  ) => Promise<boolean>;
  openHostAiTerminal: (host: SshHostPublic) => Promise<boolean>;
  openHostFileManager: (host: SshHostPublic, initialPath?: string) => void;
  openServicePreview: (target: ServicePreviewTarget) => void;
  launchPackageTask: (input: LaunchPackageTaskInput) => void;
  focusWindow: (windowId: string) => void;
  toggleMinimize: (windowId: string) => void;
  toggleMaximize: (windowId: string) => void;
  closeSession: (sessionId: string) => Promise<void>;
  closeFileWindow: (fileWindowId: string) => void;
  closeTaskWindow: (taskId: string) => void;
  cancelTaskWindow: (taskId: string) => Promise<void>;
  closePreviewWindow: (previewId: string) => void;
  removeHostSessionsLocally: (hostId: string) => void;
  refreshSessions: () => Promise<void>;
  registerHosts: (hosts: SshHostPublic[]) => void;
};

const TerminalDesktopContext = createContext<TerminalDesktopContextValue | null>(null);

function computeDefaultRect(
  index: number,
  mode: "terminal" | "ai-terminal" | "files" | "preview" = "terminal",
): Omit<FloatingWindowRect, "zIndex" | "minimized" | "maximized"> {
  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;
  const width =
    mode === "ai-terminal" || mode === "preview" || mode === "files"
      ? Math.min(1180, Math.max(780, vw - 64))
      : Math.min(820, Math.max(480, vw - 96));
  const height =
    mode === "ai-terminal" || mode === "preview" || mode === "files"
      ? Math.min(700, Math.max(460, vh - 136))
      : Math.min(500, Math.max(320, vh - 180));
  const step = (index % 6) * 28;
  const baseX = Math.max(24, Math.floor((vw - width) / 2) - 40 + step);
  const baseY = Math.max(48, Math.floor((vh - height) / 2) - 36 + step);
  return {
    x: Math.min(baseX, Math.max(24, vw - width - 24)),
    y: Math.min(baseY, Math.max(40, vh - height - 104)),
    width,
    height,
  };
}

export function TerminalDesktopProvider({ children }: { children: ReactNode }) {
  const [windows, setWindows] = useState<TerminalWindowState[]>([]);
  const [fileWindows, setFileWindows] = useState<FileManagerWindowState[]>([]);
  const [taskWindows, setTaskWindows] = useState<TaskWindowState[]>([]);
  const [previewWindows, setPreviewWindows] = useState<PreviewWindowState[]>([]);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [openingHostId, setOpeningHostId] = useState<string | null>(null);
  const [lastError, setLastError] = useState<string | null>(null);
  const [hostsMap, setHostsMap] = useState<Map<string, SshHostPublic>>(() => new Map());
  const [unreadIds, setUnreadIds] = useState<Set<string>>(() => new Set());
  const focusedIdRef = useRef<string | null>(null);
  focusedIdRef.current = focusedId;
  const windowsRef = useRef<TerminalWindowState[]>(windows);
  windowsRef.current = windows;
  const zCounterRef = useRef(50);
  const taskStreamsRef = useRef<Map<string, EventSource>>(new Map());
  const taskCallbacksRef = useRef<Map<string, (ok: boolean) => void>>(new Map());

  const closeTaskStream = useCallback((taskId: string) => {
    const es = taskStreamsRef.current.get(taskId);
    if (es) {
      es.close();
      taskStreamsRef.current.delete(taskId);
    }
  }, []);

  const attachTaskStream = useCallback(
    (taskId: string) => {
      if (typeof window === "undefined" || taskStreamsRef.current.has(taskId)) return;

      const es = new EventSource(`/api/software/tasks/${taskId}/stream`);
      taskStreamsRef.current.set(taskId, es);

      es.addEventListener("snapshot", (event) => {
        try {
          const parsed = JSON.parse((event as MessageEvent<string>).data) as {
            task?: SoftwareTaskInfo;
          };
          const snap = parsed.task;
          if (!snap) return;
          setTaskWindows((prev) =>
            prev.map((t) =>
              t.id === taskId
                ? {
                    ...t,
                    status: snap.status,
                    output: snap.output,
                    exitCode: snap.exitCode,
                    finishedAt: snap.finishedAt,
                  }
                : t,
            ),
          );
        } catch {
          // ignore malformed payload
        }
      });

      es.addEventListener("output", (event) => {
        try {
          const parsed = JSON.parse((event as MessageEvent<string>).data) as { data?: string };
          if (!parsed.data) return;
          const chunk = parsed.data;
          setTaskWindows((prev) =>
            prev.map((t) => (t.id === taskId ? { ...t, output: t.output + chunk } : t)),
          );
        } catch {
          // ignore
        }
      });

      es.addEventListener("done", (event) => {
        let taskOk = false;
        let finalExitCode: number | null = null;
        try {
          const parsed = JSON.parse((event as MessageEvent<string>).data) as {
            ok?: boolean;
            exitCode?: number | null;
          };
          taskOk = Boolean(parsed.ok);
          finalExitCode = parsed.exitCode ?? (taskOk ? 0 : 1);
        } catch {
          taskOk = false;
          finalExitCode = 1;
        }

        setTaskWindows((prev) =>
          prev.map((t) =>
            t.id === taskId
              ? {
                  ...t,
                  status: taskOk ? "success" : "error",
                  exitCode: finalExitCode,
                  finishedAt: Date.now(),
                }
              : t,
          ),
        );

        closeTaskStream(taskId);
        const cb = taskCallbacksRef.current.get(taskId);
        if (cb) {
          taskCallbacksRef.current.delete(taskId);
          cb(taskOk);
        }
      });

      es.onerror = () => {
        // EventSource 在连接中断时会自动重试；若已关闭则清理句柄
        if (es.readyState === EventSource.CLOSED) {
          taskStreamsRef.current.delete(taskId);
        }
      };
    },
    [closeTaskStream],
  );

  const mergeTasks = useCallback(
    (tasks: SoftwareTaskInfo[]) => {
      setTaskWindows((prev) => {
        const prevMap = new Map(prev.map((t) => [t.id, t]));
        const next: TaskWindowState[] = [];

        tasks.forEach((task, idx) => {
          const existing = prevMap.get(task.id);
          if (existing) {
            next.push({
              ...existing,
              status: task.status,
              exitCode: task.exitCode,
              finishedAt: task.finishedAt,
              // 若本地尚未建立流或任务已结束，同步后端完整输出
              output:
                task.output.length >= existing.output.length || task.status !== "running"
                  ? task.output
                  : existing.output,
            });
          } else {
            zCounterRef.current += 1;
            const rect = computeDefaultRect(idx);
            next.push({
              id: task.id,
              kind: task.kind,
              hostId: task.hostId,
              hostName: task.hostName,
              title: task.title,
              status: task.status,
              output: task.output,
              exitCode: task.exitCode,
              startedAt: task.startedAt,
              finishedAt: task.finishedAt,
              ...rect,
              zIndex: zCounterRef.current,
              minimized: false,
              maximized: false,
            });
          }
        });

        return next;
      });

      for (const task of tasks) {
        if (task.status === "running") {
          attachTaskStream(task.id);
        } else {
          closeTaskStream(task.id);
        }
      }
    },
    [attachTaskStream, closeTaskStream],
  );

  const refreshTasks = useCallback(async () => {
    try {
      const res = await fetch("/api/software/tasks");
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        tasks?: SoftwareTaskInfo[];
      } | null;
      if (data?.ok && Array.isArray(data.tasks)) {
        mergeTasks(data.tasks);
      }
    } catch {
      // ignore
    }
  }, [mergeTasks]);

  const mergeSessions = useCallback((sessions: SshTerminalSessionInfo[]) => {
    setWindows((prev) => {
      const prevMap = new Map(prev.map((w) => [w.session.id, w]));
      const next: TerminalWindowState[] = [];

      sessions.forEach((session, idx) => {
        const existing = prevMap.get(session.id);
        if (existing) {
          next.push({ ...existing, session });
        } else {
          zCounterRef.current += 1;
          const rect = computeDefaultRect(idx);
          next.push({
            session,
            ...rect,
            zIndex: zCounterRef.current,
            minimized: false,
            maximized: false,
          });
        }
      });

      return next;
    });
  }, []);

  const refreshSessions = useCallback(async () => {
    try {
      const res = await fetch("/api/ssh/sessions");
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        sessions?: SshTerminalSessionInfo[];
      } | null;
      if (data?.ok && Array.isArray(data.sessions)) {
        mergeSessions(data.sessions);
      }
    } catch {
      // ignore
    }
  }, [mergeSessions]);

  useEffect(() => {
    void refreshSessions();
    void refreshTasks();
  }, [refreshSessions, refreshTasks]);

  useEffect(() => {
    const syncOnFocus = () => {
      if (document.visibilityState === "visible") {
        void refreshTasks();
      }
    };
    window.addEventListener("focus", syncOnFocus);
    document.addEventListener("visibilitychange", syncOnFocus);
    return () => {
      window.removeEventListener("focus", syncOnFocus);
      document.removeEventListener("visibilitychange", syncOnFocus);
    };
  }, [refreshTasks]);

  useEffect(() => {
    const streams = taskStreamsRef.current;
    return () => {
      for (const es of streams.values()) {
        es.close();
      }
      streams.clear();
    };
  }, []);

  const registerHosts = useCallback((hosts: SshHostPublic[]) => {
    setHostsMap(new Map(hosts.map((h) => [h.id, h])));
  }, []);

  const openHostTerminal = useCallback(
    async (
      host: SshHostPublic,
      options?: { mode?: "terminal" | "ai-terminal" },
    ): Promise<boolean> => {
      const mode = options?.mode ?? "terminal";
      setOpeningHostId(host.id);
      setLastError(null);
      try {
        const response = await fetch("/api/ssh/sessions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            hostId: host.id,
            mode,
            cols: mode === "ai-terminal" ? 90 : 120,
            rows: 32,
          }),
        });
        const data = (await response.json().catch(() => null)) as {
          ok?: boolean;
          session?: SshTerminalSessionInfo;
          error?: string;
        } | null;

        if (!response.ok || !data?.ok || !data.session) {
          setLastError(data?.error ?? `无法连接到 ${host.name}。`);
          return false;
        }

        const newSession = data.session;
        zCounterRef.current += 1;
        const nextZ = zCounterRef.current;

        setWindows((prev) => {
          const rect = computeDefaultRect(prev.length + taskWindows.length, mode);
          return [
            ...prev,
            {
              session: newSession,
              mode,
              ...rect,
              zIndex: nextZ,
              minimized: false,
              maximized: false,
            },
          ];
        });
        setFocusedId(newSession.id);
        return true;
      } catch {
        setLastError("创建 SSH 终端会话失败，请检查网络连接。");
        return false;
      } finally {
        setOpeningHostId(null);
      }
    },
    [taskWindows.length],
  );

  const openHostAiTerminal = useCallback(
    async (host: SshHostPublic): Promise<boolean> => {
      return openHostTerminal(host, { mode: "ai-terminal" });
    },
    [openHostTerminal],
  );

  const openHostFileManager = useCallback(
    (host: SshHostPublic, initialPath?: string) => {
      zCounterRef.current += 1;
      const nextZ = zCounterRef.current;

      setFileWindows((prev) => {
        const existing = prev.find((f) => f.host.id === host.id);
        if (existing) {
          setFocusedId(existing.id);
          return prev.map((f) =>
            f.id === existing.id ? { ...f, host, minimized: false, zIndex: nextZ } : f,
          );
        }

        const id = `files-${host.id}-${Date.now()}`;
        const rect = computeDefaultRect(windows.length + taskWindows.length + prev.length, "files");
        setFocusedId(id);
        return [
          ...prev,
          {
            id,
            host,
            initialPath,
            ...rect,
            zIndex: nextZ,
            minimized: false,
            maximized: false,
          },
        ];
      });
    },
    [taskWindows.length, windows.length],
  );

  const openServicePreview = useCallback(
    (target: ServicePreviewTarget) => {
      const targetKey = target.lanServiceId
        ? `lan-service|${target.lanServiceId}`
        : target.lanServiceOriginKey
          ? `lan-origin|${target.lanServiceOriginKey}`
          : [
              target.mode ?? "",
              target.hostId ?? "",
              target.scheme ?? "http",
              target.targetHost ?? "127.0.0.1",
              target.targetPort ?? "",
              target.initialPath ?? "/",
            ].join("|");

      zCounterRef.current += 1;
      const nextZ = zCounterRef.current;

      setPreviewWindows((prev) => {
        const existing = prev.find((p) => p.targetKey === targetKey);
        if (existing) {
          setFocusedId(existing.id);
          return prev.map((p) =>
            p.id === existing.id ? { ...p, target, minimized: false, zIndex: nextZ } : p,
          );
        }

        const id = `preview-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const rect = computeDefaultRect(
          windows.length + taskWindows.length + prev.length,
          "preview",
        );
        setFocusedId(id);
        return [
          ...prev,
          {
            id,
            targetKey,
            target,
            ...rect,
            zIndex: nextZ,
            minimized: false,
            maximized: false,
          },
        ];
      });
    },
    [taskWindows.length, windows.length],
  );

  const launchPackageTask = useCallback(
    (input: LaunchPackageTaskInput) => {
      setLastError(null);
      void (async () => {
        try {
          const payload = (() => {
            switch (input.kind) {
              case "software":
                return {
                  kind: "software",
                  hostId: input.hostId,
                  hostName: input.hostName,
                  title: input.title,
                  softwareId: input.softwareId,
                  action: input.action,
                };
              case "software-extra":
                return {
                  kind: "software-extra",
                  hostId: input.hostId,
                  hostName: input.hostName,
                  title: input.title,
                  softwareId: input.softwareId,
                  extraActionId: input.extraActionId,
                };
              case "system-pkg":
                return {
                  kind: "system-pkg",
                  hostId: input.hostId,
                  hostName: input.hostName,
                  title: input.title,
                  packageName: input.packageName,
                };
              case "mesh-deploy":
              case "services-deploy":
              case "proxy-deploy":
                return {
                  kind: input.kind,
                  hostId: input.hostId ?? input.kind,
                  hostName: input.hostName,
                  title: input.title,
                  hostIds: input.hostIds,
                };
              case "system":
                return {
                  kind: "system",
                  hostId: input.hostId,
                  hostName: input.hostName,
                  title: input.title,
                  actionId: input.actionId,
                };
            }
          })();

          const response = await fetch("/api/software/tasks", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          });
          const data = (await response.json().catch(() => null)) as {
            ok?: boolean;
            task?: SoftwareTaskInfo;
            error?: string;
          } | null;

          if (!response.ok || !data?.ok || !data.task) {
            setLastError(data?.error ?? `启动任务「${input.title}」失败。`);
            input.onFinished?.(false);
            return;
          }

          const task = data.task;
          zCounterRef.current += 1;
          const nextZ = zCounterRef.current;
          const rect = computeDefaultRect(windows.length + taskWindows.length);

          if (input.onFinished) {
            taskCallbacksRef.current.set(task.id, input.onFinished);
          }

          setTaskWindows((prev) => [
            ...prev.filter((t) => t.id !== task.id),
            {
              id: task.id,
              kind: task.kind,
              hostId: task.hostId,
              hostName: task.hostName,
              title: task.title,
              status: task.status,
              output: task.output,
              exitCode: task.exitCode,
              startedAt: task.startedAt,
              finishedAt: task.finishedAt,
              ...rect,
              zIndex: nextZ,
              minimized: false,
              maximized: false,
            },
          ]);
          setFocusedId(task.id);
          attachTaskStream(task.id);
        } catch {
          setLastError(`启动任务「${input.title}」失败，请检查网络连接。`);
          input.onFinished?.(false);
        }
      })();
    },
    [attachTaskStream, taskWindows.length, windows.length],
  );

  const clearUnread = useCallback((windowId: string) => {
    setUnreadIds((prev) => {
      if (!prev.has(windowId)) return prev;
      const next = new Set(prev);
      next.delete(windowId);
      return next;
    });
  }, []);

  const handleSessionOutput = useCallback((sessionId: string) => {
    const win = windowsRef.current.find((w) => w.session.id === sessionId);
    const isVisibleAndFocused = Boolean(
      win && !win.minimized && focusedIdRef.current === sessionId,
    );
    if (isVisibleAndFocused) return;
    setUnreadIds((prev) => {
      if (prev.has(sessionId)) return prev;
      const next = new Set(prev);
      next.add(sessionId);
      return next;
    });
  }, []);

  const focusWindow = useCallback(
    (windowId: string) => {
      zCounterRef.current += 1;
      const nextZ = zCounterRef.current;
      setFocusedId(windowId);
      clearUnread(windowId);
      setWindows((prev) =>
        prev.map((w) =>
          w.session.id === windowId ? { ...w, zIndex: nextZ, minimized: false } : w,
        ),
      );
      setTaskWindows((prev) =>
        prev.map((t) => (t.id === windowId ? { ...t, zIndex: nextZ, minimized: false } : t)),
      );
      setPreviewWindows((prev) =>
        prev.map((p) => (p.id === windowId ? { ...p, zIndex: nextZ, minimized: false } : p)),
      );
      setFileWindows((prev) =>
        prev.map((f) => (f.id === windowId ? { ...f, zIndex: nextZ, minimized: false } : f)),
      );
    },
    [clearUnread],
  );

  const updateRect = useCallback(
    (
      windowId: string,
      patch: Partial<Pick<FloatingWindowRect, "x" | "y" | "width" | "height">>,
    ) => {
      setWindows((prev) => prev.map((w) => (w.session.id === windowId ? { ...w, ...patch } : w)));
      setTaskWindows((prev) => prev.map((t) => (t.id === windowId ? { ...t, ...patch } : t)));
      setPreviewWindows((prev) => prev.map((p) => (p.id === windowId ? { ...p, ...patch } : p)));
      setFileWindows((prev) => prev.map((f) => (f.id === windowId ? { ...f, ...patch } : f)));
    },
    [],
  );

  const toggleMinimize = useCallback(
    (windowId: string) => {
      let restoring = false;
      let nextZ = zCounterRef.current;

      const targetTerm = windows.find((w) => w.session.id === windowId);
      const targetTask = taskWindows.find((t) => t.id === windowId);
      const targetPreview = previewWindows.find((p) => p.id === windowId);
      const targetFile = fileWindows.find((f) => f.id === windowId);

      if (
        targetTerm?.minimized ||
        targetTask?.minimized ||
        targetPreview?.minimized ||
        targetFile?.minimized
      ) {
        restoring = true;
        zCounterRef.current += 1;
        nextZ = zCounterRef.current;
      }

      if (targetTerm) {
        setWindows((prev) =>
          prev.map((w) =>
            w.session.id === windowId
              ? restoring
                ? { ...w, minimized: false, zIndex: nextZ }
                : { ...w, minimized: true }
              : w,
          ),
        );
      }
      if (targetTask) {
        setTaskWindows((prev) =>
          prev.map((t) =>
            t.id === windowId
              ? restoring
                ? { ...t, minimized: false, zIndex: nextZ }
                : { ...t, minimized: true }
              : t,
          ),
        );
      }
      if (targetPreview) {
        setPreviewWindows((prev) =>
          prev.map((p) =>
            p.id === windowId
              ? restoring
                ? { ...p, minimized: false, zIndex: nextZ }
                : { ...p, minimized: true }
              : p,
          ),
        );
      }
      if (targetFile) {
        setFileWindows((prev) =>
          prev.map((f) =>
            f.id === windowId
              ? restoring
                ? { ...f, minimized: false, zIndex: nextZ }
                : { ...f, minimized: true }
              : f,
          ),
        );
      }

      if (restoring) {
        setFocusedId(windowId);
        if (targetTerm) {
          clearUnread(windowId);
        }
      }
    },
    [windows, taskWindows, previewWindows, fileWindows, clearUnread],
  );

  const toggleMaximize = useCallback((windowId: string) => {
    zCounterRef.current += 1;
    const nextZ = zCounterRef.current;
    setFocusedId(windowId);
    setWindows((prev) =>
      prev.map((w) =>
        w.session.id === windowId
          ? { ...w, maximized: !w.maximized, minimized: false, zIndex: nextZ }
          : w,
      ),
    );
    setTaskWindows((prev) =>
      prev.map((t) =>
        t.id === windowId ? { ...t, maximized: !t.maximized, minimized: false, zIndex: nextZ } : t,
      ),
    );
    setPreviewWindows((prev) =>
      prev.map((p) =>
        p.id === windowId ? { ...p, maximized: !p.maximized, minimized: false, zIndex: nextZ } : p,
      ),
    );
    setFileWindows((prev) =>
      prev.map((f) =>
        f.id === windowId ? { ...f, maximized: !f.maximized, minimized: false, zIndex: nextZ } : f,
      ),
    );
  }, []);

  const closeSession = useCallback(
    async (sessionId: string) => {
      clearUnread(sessionId);
      setWindows((prev) => prev.filter((w) => w.session.id !== sessionId));
      setFocusedId((curr) => (curr === sessionId ? null : curr));
      await fetch(`/api/ssh/sessions/${sessionId}`, { method: "DELETE" }).catch(() => {});
    },
    [clearUnread],
  );

  const closeTaskWindow = useCallback(
    (taskId: string) => {
      closeTaskStream(taskId);
      taskCallbacksRef.current.delete(taskId);
      setTaskWindows((prev) => prev.filter((t) => !(t.id === taskId && t.status !== "running")));
      setFocusedId((curr) => (curr === taskId ? null : curr));
      void fetch(`/api/software/tasks/${taskId}`, { method: "DELETE" }).catch(() => {});
    },
    [closeTaskStream],
  );

  const cancelTaskWindow = useCallback(async (taskId: string) => {
    try {
      await fetch(`/api/software/tasks/${taskId}/cancel`, { method: "POST" });
    } catch {
      // ignore
    }
  }, []);

  const closePreviewWindow = useCallback((previewId: string) => {
    setPreviewWindows((prev) => prev.filter((p) => p.id !== previewId));
    setFocusedId((curr) => (curr === previewId ? null : curr));
  }, []);

  const closeFileWindow = useCallback((fileWindowId: string) => {
    setFileWindows((prev) => prev.filter((f) => f.id !== fileWindowId));
    setFocusedId((curr) => (curr === fileWindowId ? null : curr));
  }, []);

  const removeHostSessionsLocally = useCallback((hostId: string) => {
    setWindows((prev) => prev.filter((w) => w.session.hostId !== hostId));
    setFileWindows((prev) => prev.filter((f) => f.host.id !== hostId));
  }, []);

  const handleStatusChange = useCallback(
    (sessionId: string, status: SshTerminalSessionInfo["status"], message?: string) => {
      setWindows((prev) =>
        prev.map((w) =>
          w.session.id === sessionId
            ? { ...w, session: { ...w.session, status, error: message ?? w.session.error } }
            : w,
        ),
      );
    },
    [],
  );

  const clearError = useCallback(() => setLastError(null), []);

  const dockWindows = useMemo<DockWindowEntry[]>(() => {
    const termEntries: DockWindowEntry[] = windows.map((w, idx) => ({
      id: w.session.id,
      kind: w.mode === "ai-terminal" ? "ai-terminal" : "terminal",
      title:
        w.mode === "ai-terminal"
          ? `AI 终端 · ${w.session.hostName}`
          : `#${idx + 1} ${w.session.hostName}`,
      status:
        w.session.status === "ready"
          ? "ready"
          : w.session.status === "closed"
            ? "closed"
            : w.session.status === "error"
              ? "error"
              : "running",
      minimized: w.minimized,
      focused: !w.minimized && focusedId === w.session.id,
      hasUnreadOutput: unreadIds.has(w.session.id),
    }));

    const taskEntries: DockWindowEntry[] = taskWindows.map((t) => ({
      id: t.id,
      kind: "task",
      title: t.title,
      status: t.status,
      minimized: t.minimized,
      focused: !t.minimized && focusedId === t.id,
      hasUnreadOutput: false,
    }));

    const previewEntries: DockWindowEntry[] = previewWindows.map((p) => ({
      id: p.id,
      kind: "preview",
      title: p.target.title,
      status: "ready",
      minimized: p.minimized,
      focused: !p.minimized && focusedId === p.id,
      hasUnreadOutput: false,
    }));

    const fileEntries: DockWindowEntry[] = fileWindows.map((f) => ({
      id: f.id,
      kind: "files",
      title: `文件 · ${f.host.name}`,
      status: "ready",
      minimized: f.minimized,
      focused: !f.minimized && focusedId === f.id,
      hasUnreadOutput: false,
    }));

    return [...termEntries, ...fileEntries, ...previewEntries, ...taskEntries];
  }, [windows, fileWindows, previewWindows, taskWindows, focusedId, unreadIds]);

  const portalTarget = typeof document !== "undefined" ? document.body : null;

  const contextValue = useMemo(
    () => ({
      windows,
      fileWindows,
      taskWindows,
      previewWindows,
      dockWindows,
      focusedId,
      openingHostId,
      lastError,
      clearError,
      openHostTerminal,
      openHostAiTerminal,
      openHostFileManager,
      openServicePreview,
      launchPackageTask,
      focusWindow,
      toggleMinimize,
      toggleMaximize,
      closeSession,
      closeFileWindow,
      closeTaskWindow,
      cancelTaskWindow,
      closePreviewWindow,
      removeHostSessionsLocally,
      refreshSessions,
      registerHosts,
    }),
    [
      windows,
      fileWindows,
      taskWindows,
      previewWindows,
      dockWindows,
      focusedId,
      openingHostId,
      lastError,
      clearError,
      openHostTerminal,
      openHostAiTerminal,
      openHostFileManager,
      openServicePreview,
      launchPackageTask,
      focusWindow,
      toggleMinimize,
      toggleMaximize,
      closeSession,
      closeFileWindow,
      closeTaskWindow,
      cancelTaskWindow,
      closePreviewWindow,
      removeHostSessionsLocally,
      refreshSessions,
      registerHosts,
    ],
  );

  return (
    <TerminalDesktopContext.Provider value={contextValue}>
      {children}

      {portalTarget &&
      (windows.length > 0 ||
        fileWindows.length > 0 ||
        taskWindows.length > 0 ||
        previewWindows.length > 0)
        ? createPortal(
            <>
              {windows.map((win) => {
                const matchingHost = hostsMap.get(win.session.hostId);
                if (win.mode === "ai-terminal") {
                  return (
                    <AiTerminalWindow
                      key={win.session.id}
                      win={win}
                      isFocused={focusedId === win.session.id}
                      onFocus={focusWindow}
                      onUpdateRect={updateRect}
                      onToggleMinimize={toggleMinimize}
                      onToggleMaximize={toggleMaximize}
                      onClose={(id) => void closeSession(id)}
                      onStatusChange={handleStatusChange}
                      onOutput={handleSessionOutput}
                    />
                  );
                }
                return (
                  <TerminalWindow
                    key={win.session.id}
                    win={win}
                    isFocused={focusedId === win.session.id}
                    onFocus={focusWindow}
                    onUpdateRect={updateRect}
                    onToggleMinimize={toggleMinimize}
                    onToggleMaximize={toggleMaximize}
                    onDuplicateHost={
                      matchingHost ? () => void openHostTerminal(matchingHost) : undefined
                    }
                    onClose={(id) => void closeSession(id)}
                    onStatusChange={handleStatusChange}
                    onOutput={handleSessionOutput}
                  />
                );
              })}

              {fileWindows.map((fileWin) => (
                <FileManagerWindow
                  key={fileWin.id}
                  win={fileWin}
                  isFocused={focusedId === fileWin.id}
                  onFocus={focusWindow}
                  onUpdateRect={updateRect}
                  onToggleMinimize={toggleMinimize}
                  onToggleMaximize={toggleMaximize}
                  onClose={closeFileWindow}
                />
              ))}

              {previewWindows.map((preview) => (
                <ServicePreviewWindow
                  key={preview.id}
                  win={preview}
                  isFocused={focusedId === preview.id}
                  onFocus={focusWindow}
                  onUpdateRect={updateRect}
                  onToggleMinimize={toggleMinimize}
                  onToggleMaximize={toggleMaximize}
                  onClose={closePreviewWindow}
                />
              ))}

              {taskWindows.map((task) => (
                <TaskOutputWindow
                  key={task.id}
                  win={task}
                  isFocused={focusedId === task.id}
                  onFocus={focusWindow}
                  onUpdateRect={updateRect}
                  onToggleMinimize={toggleMinimize}
                  onToggleMaximize={toggleMaximize}
                  onCancel={(id) => void cancelTaskWindow(id)}
                  onClose={closeTaskWindow}
                />
              ))}
            </>,
            portalTarget,
          )
        : null}
    </TerminalDesktopContext.Provider>
  );
}

export function useTerminalDesktop(): TerminalDesktopContextValue {
  const ctx = useContext(TerminalDesktopContext);
  if (!ctx) {
    throw new Error("useTerminalDesktop must be used within TerminalDesktopProvider");
  }
  return ctx;
}
