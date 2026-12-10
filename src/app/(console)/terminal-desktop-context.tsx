"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import type { SshHostPublic, SshTerminalSessionInfo } from "@/lib/ssh/types";

import { TerminalWindow, type TerminalWindowState } from "./ssh/terminal-window";

type TerminalDesktopContextValue = {
  windows: TerminalWindowState[];
  focusedId: string | null;
  openingHostId: string | null;
  lastError: string | null;
  clearError: () => void;
  openHostTerminal: (host: SshHostPublic) => Promise<boolean>;
  focusWindow: (sessionId: string) => void;
  toggleMinimize: (sessionId: string) => void;
  toggleMaximize: (sessionId: string) => void;
  closeSession: (sessionId: string) => Promise<void>;
  removeHostSessionsLocally: (hostId: string) => void;
  refreshSessions: () => Promise<void>;
  registerHosts: (hosts: SshHostPublic[]) => void;
};

const TerminalDesktopContext = createContext<TerminalDesktopContextValue | null>(null);

function computeDefaultRect(index: number) {
  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;
  const width = Math.min(820, Math.max(480, vw - 96));
  const height = Math.min(500, Math.max(320, vh - 180));
  const step = (index % 6) * 28;
  const baseX = Math.max(24, Math.floor((vw - width) / 2) - 40 + step);
  const baseY = Math.max(56, Math.floor((vh - height) / 2) - 40 + step);
  return {
    x: Math.min(baseX, Math.max(24, vw - width - 24)),
    y: Math.min(baseY, Math.max(48, vh - height - 104)),
    width,
    height,
  };
}

export function TerminalDesktopProvider({ children }: { children: ReactNode }) {
  const [windows, setWindows] = useState<TerminalWindowState[]>([]);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [openingHostId, setOpeningHostId] = useState<string | null>(null);
  const [lastError, setLastError] = useState<string | null>(null);
  const [hostsMap, setHostsMap] = useState<Map<string, SshHostPublic>>(() => new Map());
  const zCounterRef = useRef(50);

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
  }, [refreshSessions]);

  const registerHosts = useCallback((hosts: SshHostPublic[]) => {
    setHostsMap(new Map(hosts.map((h) => [h.id, h])));
  }, []);

  const openHostTerminal = useCallback(async (host: SshHostPublic): Promise<boolean> => {
    setOpeningHostId(host.id);
    setLastError(null);
    try {
      const response = await fetch("/api/ssh/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hostId: host.id, cols: 120, rows: 32 }),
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
        const rect = computeDefaultRect(prev.length);
        return [
          ...prev,
          {
            session: newSession,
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
  }, []);

  const focusWindow = useCallback((sessionId: string) => {
    zCounterRef.current += 1;
    const nextZ = zCounterRef.current;
    setFocusedId(sessionId);
    setWindows((prev) =>
      prev.map((w) => (w.session.id === sessionId ? { ...w, zIndex: nextZ, minimized: false } : w)),
    );
  }, []);

  const updateRect = useCallback(
    (
      sessionId: string,
      patch: Partial<Pick<TerminalWindowState, "x" | "y" | "width" | "height">>,
    ) => {
      setWindows((prev) => prev.map((w) => (w.session.id === sessionId ? { ...w, ...patch } : w)));
    },
    [],
  );

  const toggleMinimize = useCallback((sessionId: string) => {
    setWindows((prev) =>
      prev.map((w) => {
        if (w.session.id !== sessionId) return w;
        const nextMinimized = !w.minimized;
        if (!nextMinimized) {
          zCounterRef.current += 1;
          setFocusedId(sessionId);
          return { ...w, minimized: false, zIndex: zCounterRef.current };
        }
        return { ...w, minimized: true };
      }),
    );
  }, []);

  const toggleMaximize = useCallback((sessionId: string) => {
    zCounterRef.current += 1;
    const nextZ = zCounterRef.current;
    setFocusedId(sessionId);
    setWindows((prev) =>
      prev.map((w) =>
        w.session.id === sessionId
          ? { ...w, maximized: !w.maximized, minimized: false, zIndex: nextZ }
          : w,
      ),
    );
  }, []);

  const closeSession = useCallback(async (sessionId: string) => {
    setWindows((prev) => prev.filter((w) => w.session.id !== sessionId));
    setFocusedId((curr) => (curr === sessionId ? null : curr));
    await fetch(`/api/ssh/sessions/${sessionId}`, { method: "DELETE" }).catch(() => {});
  }, []);

  const removeHostSessionsLocally = useCallback((hostId: string) => {
    setWindows((prev) => prev.filter((w) => w.session.hostId !== hostId));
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

  const portalTarget = typeof document !== "undefined" ? document.body : null;

  return (
    <TerminalDesktopContext.Provider
      value={{
        windows,
        focusedId,
        openingHostId,
        lastError,
        clearError,
        openHostTerminal,
        focusWindow,
        toggleMinimize,
        toggleMaximize,
        closeSession,
        removeHostSessionsLocally,
        refreshSessions,
        registerHosts,
      }}
    >
      {children}

      {/* 使用 Portal 直接挂载到 document.body，彻底规避祖先 transform 动画导致 fixed 最大化偏移的问题 */}
      {portalTarget && windows.length > 0
        ? createPortal(
            <>
              {windows.map((win) => {
                const matchingHost = hostsMap.get(win.session.hostId);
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
                  />
                );
              })}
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
