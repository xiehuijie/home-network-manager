"use client";

import type { SshTerminalSessionInfo } from "@/lib/ssh/types";

import { FloatingWindowFrame, type FloatingWindowRect } from "../components/floating-window-frame";
import { TerminalPane } from "./terminal-pane";

export type TerminalWindowState = FloatingWindowRect & {
  session: SshTerminalSessionInfo;
  mode?: "terminal" | "ai-terminal";
};

type TerminalWindowProps = {
  win: TerminalWindowState;
  isFocused: boolean;
  onFocus: (sessionId: string) => void;
  onUpdateRect: (
    sessionId: string,
    patch: Partial<Pick<FloatingWindowRect, "x" | "y" | "width" | "height">>,
  ) => void;
  onToggleMinimize: (sessionId: string) => void;
  onToggleMaximize: (sessionId: string) => void;
  onDuplicateHost?: () => void;
  onClose: (sessionId: string) => void;
  onStatusChange: (
    sessionId: string,
    status: SshTerminalSessionInfo["status"],
    message?: string,
  ) => void;
  onOutput?: (sessionId: string) => void;
};

export function TerminalWindow({
  win,
  isFocused,
  onFocus,
  onUpdateRect,
  onToggleMinimize,
  onToggleMaximize,
  onDuplicateHost,
  onClose,
  onStatusChange,
  onOutput,
}: TerminalWindowProps) {
  const { session } = win;

  const frameStatus =
    session.status === "ready"
      ? "ready"
      : session.status === "closed"
        ? "closed"
        : session.status === "error"
          ? "error"
          : "running";

  return (
    <FloatingWindowFrame
      id={session.id}
      title={session.hostName}
      subtitle={`${session.username}@${session.hostAddress}`}
      status={frameStatus}
      rect={win}
      isFocused={isFocused}
      closeTitle="关闭终端会话"
      onFocus={onFocus}
      onUpdateRect={onUpdateRect}
      onToggleMinimize={onToggleMinimize}
      onToggleMaximize={onToggleMaximize}
      onClose={onClose}
      extraTitleActions={
        onDuplicateHost ? (
          <button
            type="button"
            title="在同主机新开一路终端窗口"
            onClick={onDuplicateHost}
            className="inline-flex size-7 items-center justify-center rounded-lg text-xs text-slate-300 transition hover:bg-white/10 hover:text-white"
          >
            +
          </button>
        ) : null
      }
    >
      <TerminalPane
        session={session}
        visible={!win.minimized}
        onStatusChange={onStatusChange}
        onOutput={onOutput}
      />
    </FloatingWindowFrame>
  );
}
