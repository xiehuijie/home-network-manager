import { randomUUID } from "node:crypto";
import type { Client, ClientChannel } from "ssh2";

import { connectSshHost } from "./client";
import { getSshHostRecord } from "./store";
import type { SshTerminalSessionInfo } from "./types";

type SessionListener = (event: TerminalStreamEvent) => void;

export type TerminalStreamEvent =
  | { type: "output"; data: string }
  | { type: "status"; status: SshTerminalSessionInfo["status"]; message?: string }
  | { type: "closed"; reason?: string };

type ManagedTerminalSession = {
  id: string;
  hostId: string;
  hostName: string;
  hostAddress: string;
  username: string;
  status: SshTerminalSessionInfo["status"];
  createdAt: string;
  lastActivityAt: string;
  cols: number;
  rows: number;
  error?: string;
  client: Client;
  channel: ClientChannel;
  /** 历史输出环形缓冲，支持页面刷新或断线重连后快速恢复最近屏幕内容 */
  buffer: string;
  listeners: Set<SessionListener>;
};

const MAX_BUFFER_CHARS = 64 * 1024;
const IDLE_TIMEOUT_MS = 1000 * 60 * 60 * 2; // 2 小时无活动自动清理

class SshTerminalSessionManager {
  private readonly sessions = new Map<string, ManagedTerminalSession>();
  private readonly cleanupTimer: ReturnType<typeof setInterval>;

  constructor() {
    this.cleanupTimer = setInterval(() => {
      this.sweepIdleSessions();
    }, 60_000);
    this.cleanupTimer.unref?.();
  }

  private toInfo(session: ManagedTerminalSession): SshTerminalSessionInfo {
    return {
      id: session.id,
      hostId: session.hostId,
      hostName: session.hostName,
      hostAddress: session.hostAddress,
      username: session.username,
      status: session.status,
      createdAt: session.createdAt,
      lastActivityAt: session.lastActivityAt,
      cols: session.cols,
      rows: session.rows,
      error: session.error,
    };
  }

  private emit(session: ManagedTerminalSession, event: TerminalStreamEvent): void {
    for (const listener of Array.from(session.listeners)) {
      try {
        listener(event);
      } catch {
        session.listeners.delete(listener);
      }
    }
  }

  private appendBuffer(session: ManagedTerminalSession, chunk: string): void {
    const next = session.buffer + chunk;
    session.buffer =
      next.length > MAX_BUFFER_CHARS ? next.slice(next.length - MAX_BUFFER_CHARS) : next;
  }

  private sweepIdleSessions(): void {
    const now = Date.now();
    for (const [id, session] of Array.from(this.sessions.entries())) {
      const last = Date.parse(session.lastActivityAt);
      if (Number.isFinite(last) && now - last > IDLE_TIMEOUT_MS) {
        this.closeSession(id, "会话长时间无活动已自动关闭。");
      }
    }
  }

  listSessions(): SshTerminalSessionInfo[] {
    return Array.from(this.sessions.values()).map((s) => this.toInfo(s));
  }

  getSessionInfo(sessionId: string): SshTerminalSessionInfo | null {
    const session = this.sessions.get(sessionId);
    return session ? this.toInfo(session) : null;
  }

  async createSession(
    hostId: string,
    cols: number = 120,
    rows: number = 34,
  ): Promise<SshTerminalSessionInfo> {
    const record = getSshHostRecord(hostId);
    if (!record) {
      throw new Error("未找到指定的主机配置。");
    }

    const established = await connectSshHost(record, {
      allowUntrustedForProbe: false,
      timeoutMs: 12_000,
    });

    const safeCols = Math.max(20, Math.min(400, Math.floor(cols)));
    const safeRows = Math.max(6, Math.min(160, Math.floor(rows)));

    const channel = await new Promise<ClientChannel>((resolve, reject) => {
      established.client.shell(
        {
          term: "xterm-256color",
          cols: safeCols,
          rows: safeRows,
        },
        (err, stream) => {
          if (err) {
            established.client.end();
            reject(err);
            return;
          }
          resolve(stream);
        },
      );
    });

    const now = new Date().toISOString();
    const id = randomUUID();
    const session: ManagedTerminalSession = {
      id,
      hostId: record.id,
      hostName: record.name,
      hostAddress: `${record.host}:${record.port}`,
      username: record.username,
      status: "ready",
      createdAt: now,
      lastActivityAt: now,
      cols: safeCols,
      rows: safeRows,
      client: established.client,
      channel,
      buffer: "",
      listeners: new Set(),
    };

    channel.on("data", (data: Buffer) => {
      const text = data.toString("utf8");
      session.lastActivityAt = new Date().toISOString();
      this.appendBuffer(session, text);
      this.emit(session, { type: "output", data: text });
    });

    channel.stderr?.on("data", (data: Buffer) => {
      const text = data.toString("utf8");
      session.lastActivityAt = new Date().toISOString();
      this.appendBuffer(session, text);
      this.emit(session, { type: "output", data: text });
    });

    channel.on("close", () => {
      this.markClosed(id, "远端 Shell 已退出。");
    });

    established.client.on("error", (err) => {
      session.status = "error";
      session.error = err.message;
      this.emit(session, { type: "status", status: "error", message: err.message });
    });

    established.client.on("close", () => {
      this.markClosed(id, "SSH 连接已断开。");
    });

    this.sessions.set(id, session);
    return this.toInfo(session);
  }

  private markClosed(sessionId: string, reason: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    if (session.status !== "closed") {
      session.status = "closed";
      this.emit(session, { type: "closed", reason });
    }
    session.listeners.clear();
    this.sessions.delete(sessionId);
  }

  subscribe(
    sessionId: string,
    listener: SessionListener,
  ): { initialBuffer: string; info: SshTerminalSessionInfo; unsubscribe: () => void } | null {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return null;
    }

    session.lastActivityAt = new Date().toISOString();
    session.listeners.add(listener);

    return {
      initialBuffer: session.buffer,
      info: this.toInfo(session),
      unsubscribe: () => {
        session.listeners.delete(listener);
      },
    };
  }

  writeInput(sessionId: string, data: string): boolean {
    const session = this.sessions.get(sessionId);
    if (!session || session.status !== "ready") {
      return false;
    }
    session.lastActivityAt = new Date().toISOString();
    session.channel.write(data);
    return true;
  }

  resize(sessionId: string, cols: number, rows: number): boolean {
    const session = this.sessions.get(sessionId);
    if (!session || session.status !== "ready") {
      return false;
    }
    const safeCols = Math.max(20, Math.min(400, Math.floor(cols)));
    const safeRows = Math.max(6, Math.min(160, Math.floor(rows)));
    session.cols = safeCols;
    session.rows = safeRows;
    session.lastActivityAt = new Date().toISOString();
    session.channel.setWindow(safeRows, safeCols, 0, 0);
    return true;
  }

  closeSession(sessionId: string, reason: string = "用户主动关闭终端会话。"): boolean {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return false;
    }
    try {
      session.channel.end();
    } catch {
      // ignore
    }
    try {
      session.client.end();
    } catch {
      // ignore
    }
    this.markClosed(sessionId, reason);
    return true;
  }

  closeSessionsByHost(hostId: string): void {
    for (const [id, session] of Array.from(this.sessions.entries())) {
      if (session.hostId === hostId) {
        this.closeSession(id, "主机配置已删除，终端会话已自动关闭。");
      }
    }
  }
}

declare global {
  var __hncSshSessionManager: SshTerminalSessionManager | undefined;
}

export const sshSessionManager: SshTerminalSessionManager =
  globalThis.__hncSshSessionManager ??
  (globalThis.__hncSshSessionManager = new SshTerminalSessionManager());
