"use client";

import "@xterm/xterm/css/xterm.css";

import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { useEffect, useRef } from "react";

import type { SshTerminalSessionInfo } from "@/lib/ssh/types";

type TerminalPaneProps = {
  session: SshTerminalSessionInfo;
  visible: boolean;
  onStatusChange: (
    sessionId: string,
    status: SshTerminalSessionInfo["status"],
    message?: string,
  ) => void;
  onOutput?: (sessionId: string) => void;
};

export function TerminalPane({ session, visible, onStatusChange, onOutput }: TerminalPaneProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const statusCallbackRef = useRef(onStatusChange);
  statusCallbackRef.current = onStatusChange;
  const outputCallbackRef = useRef(onOutput);
  outputCallbackRef.current = onOutput;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const terminal = new Terminal({
      cursorBlink: true,
      fontSize: 13,
      lineHeight: 1.35,
      fontFamily:
        'var(--font-geist-mono), "JetBrains Mono", "Cascadia Mono", Consolas, Menlo, monospace',
      theme: {
        background: "#0b1120",
        foreground: "#e2e8f0",
        cursor: "#38bdf8",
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

    let pendingInput = "";
    let flushTimer: ReturnType<typeof setTimeout> | null = null;

    const flushInput = () => {
      if (!pendingInput) return;
      const chunk = pendingInput;
      pendingInput = "";
      void fetch(`/api/ssh/sessions/${session.id}/input`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ data: chunk }),
      }).catch(() => {});
    };

    const dataDisposable = terminal.onData((data) => {
      pendingInput += data;
      if (flushTimer === null) {
        flushTimer = setTimeout(() => {
          flushTimer = null;
          flushInput();
        }, 12);
      }
    });

    const syncResize = () => {
      try {
        fitAddon.fit();
        const cols = terminal.cols;
        const rows = terminal.rows;
        if (cols > 0 && rows > 0) {
          void fetch(`/api/ssh/sessions/${session.id}/resize`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ cols, rows }),
          }).catch(() => {});
        }
      } catch {
        // 容器处于隐藏状态时忽略 fit 错误
      }
    };

    const resizeObserver = new ResizeObserver(() => {
      if (container.clientWidth > 0 && container.clientHeight > 0) {
        syncResize();
      }
    });
    resizeObserver.observe(container);

    const eventSource = new EventSource(`/api/ssh/sessions/${session.id}/stream`);

    eventSource.addEventListener("ready", (evt) => {
      const payload = JSON.parse((evt as MessageEvent<string>).data) as {
        initialBuffer?: string;
      };
      if (payload.initialBuffer) {
        terminal.write(payload.initialBuffer);
      }
      statusCallbackRef.current(session.id, "ready");
      syncResize();
      terminal.focus();
    });

    eventSource.addEventListener("output", (evt) => {
      const payload = JSON.parse((evt as MessageEvent<string>).data) as { data?: string };
      if (payload.data) {
        terminal.write(payload.data);
        outputCallbackRef.current?.(session.id);
      }
    });

    eventSource.addEventListener("status", (evt) => {
      const payload = JSON.parse((evt as MessageEvent<string>).data) as {
        status: SshTerminalSessionInfo["status"];
        message?: string;
      };
      statusCallbackRef.current(session.id, payload.status, payload.message);
      if (payload.message) {
        terminal.writeln(`\r\n\x1b[33m[${payload.message}]\x1b[0m`);
      }
    });

    eventSource.addEventListener("closed", (evt) => {
      const payload = JSON.parse((evt as MessageEvent<string>).data) as { reason?: string };
      terminal.writeln(`\r\n\x1b[31m[会话已关闭] ${payload.reason ?? ""}\x1b[0m`);
      statusCallbackRef.current(session.id, "closed", payload.reason);
      eventSource.close();
    });

    eventSource.onerror = () => {
      if (eventSource.readyState === EventSource.CLOSED) {
        statusCallbackRef.current(session.id, "closed", "终端流连接已断开。");
      }
    };

    return () => {
      if (flushTimer !== null) {
        clearTimeout(flushTimer);
      }
      dataDisposable.dispose();
      resizeObserver.disconnect();
      eventSource.close();
      terminal.dispose();
      terminalRef.current = null;
      fitAddonRef.current = null;
    };
  }, [session.id]);

  useEffect(() => {
    if (!visible) return;
    const timer = setTimeout(() => {
      try {
        fitAddonRef.current?.fit();
        terminalRef.current?.focus();
      } catch {
        // ignore
      }
    }, 30);
    return () => clearTimeout(timer);
  }, [visible]);

  return (
    <div
      ref={containerRef}
      className="h-full w-full overflow-hidden rounded-2xl bg-[#0b1120] p-2.5"
    />
  );
}
