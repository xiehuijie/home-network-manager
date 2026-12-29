import { randomBytes, randomUUID } from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import type { Client, ClientChannel } from "ssh2";

import { sshActivityStore } from "./activity-store";
import { connectSshHost } from "./client";
import { formatEndpointHostPort } from "./endpoints";
import { buildInteractiveProxyInitCommand } from "./proxy-hook";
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
  endpointId?: string;
  endpointLabel?: string;
  username: string;
  mode: "terminal" | "ai-terminal";
  activityId?: string;
  proxyApplied?: string;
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

export type TerminalCommandExecutionResult = {
  command: string;
  output: string;
  exitCode: number | null;
  durationMs: number;
  timedOut: boolean;
  aborted: boolean;
  truncated: boolean;
};

const MAX_BUFFER_CHARS = 64 * 1024;
const MAX_CAPTURE_CHARS = 64 * 1024;
const MAX_AI_OUTPUT_CHARS = 12_000;
const IDLE_TIMEOUT_MS = 1000 * 60 * 60 * 2; // 2 小时无活动自动清理

/**
 * 去除终端输出中的 ANSI 转义序列（CSI / OSC / 控制字符），便于 AI 准确读取命令结果。
 */
export function stripAnsiSequences(input: string): string {
  return (
    input
      // OSC sequences: ESC ] ... BEL or ESC \
      // eslint-disable-next-line no-control-regex
      .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
      // CSI sequences: ESC [ ... final byte
      // eslint-disable-next-line no-control-regex
      .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
      // 2-byte ESC sequences
      // eslint-disable-next-line no-control-regex
      .replace(/\x1b[@-Z\\-_]/g, "")
      .replace(/\r\n/g, "\n")
      .replace(/\r/g, "\n")
  );
}

function truncateForAi(text: string): { text: string; truncated: boolean } {
  if (text.length <= MAX_AI_OUTPUT_CHARS) {
    return { text, truncated: false };
  }
  const head = text.slice(0, 4_000);
  const tail = text.slice(-7_500);
  const omitted = text.length - head.length - tail.length;
  return {
    text: `${head}\n\n... [输出过长，已省略中间 ${omitted} 个字符] ...\n\n${tail}`,
    truncated: true,
  };
}

type SharedSessionState = {
  sessions: Map<string, ManagedTerminalSession>;
  cleanupTimer: ReturnType<typeof setInterval> | null;
};

const globalForSessions = globalThis as unknown as {
  __hncSshSessionsState?: SharedSessionState;
};

function getSharedSessionState(): SharedSessionState {
  if (!globalForSessions.__hncSshSessionsState) {
    globalForSessions.__hncSshSessionsState = {
      sessions: new Map(),
      cleanupTimer: null,
    };
  }
  return globalForSessions.__hncSshSessionsState;
}

class SshTerminalSessionManager {
  private readonly sessions: Map<string, ManagedTerminalSession>;

  constructor(shared?: SharedSessionState) {
    const state = shared ?? getSharedSessionState();
    this.sessions = state.sessions;
    if (!state.cleanupTimer) {
      state.cleanupTimer = setInterval(() => {
        this.sweepIdleSessions();
      }, 60_000);
      state.cleanupTimer.unref?.();
    }
  }

  private toInfo(session: ManagedTerminalSession): SshTerminalSessionInfo {
    return {
      id: session.id,
      hostId: session.hostId,
      hostName: session.hostName,
      hostAddress: session.hostAddress,
      endpointId: session.endpointId,
      endpointLabel: session.endpointLabel,
      username: session.username,
      mode: session.mode,
      activityId: session.activityId,
      proxyApplied: session.proxyApplied,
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
    options?: { mode?: "terminal" | "ai-terminal" },
  ): Promise<SshTerminalSessionInfo> {
    const record = getSshHostRecord(hostId);
    if (!record) {
      throw new Error("未找到指定的主机配置。");
    }

    const mode = options?.mode === "ai-terminal" ? "ai-terminal" : "terminal";
    const established = await connectSshHost(record, {
      allowUntrustedForProbe: false,
      timeoutMs: 12_000,
    });

    const actualAddress = formatEndpointHostPort(
      established.endpoint.host,
      established.endpoint.port,
    );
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

    const proxyInit = buildInteractiveProxyInitCommand(record.proxy);
    const now = new Date().toISOString();
    const id = randomUUID();

    const activity = sshActivityStore.openActivity({
      hostId: record.id,
      hostName: record.name,
      category: "terminal",
      kind: "session",
      reason:
        mode === "ai-terminal"
          ? `AI 终端会话 (${record.username}@${established.endpoint.host}:${established.endpoint.port})`
          : `用户手动打开终端 (${record.username}@${established.endpoint.host}:${established.endpoint.port})`,
      proxyUrl: proxyInit?.proxyUrl,
      metadata: {
        action: mode === "ai-terminal" ? "AI 终端" : "手动终端",
        terminalMode: mode === "ai-terminal" ? "ai" : "manual",
      },
      initialTranscript: [
        `[${new Date().toLocaleTimeString("zh-CN", { hour12: false })}] === ${mode === "ai-terminal" ? "AI 终端" : "手动终端"}会话已建立 ===`,
        proxyInit ? `[代理 Hook] 已自动注入会话代理: ${proxyInit.proxyUrl}` : "[代理 Hook] 未启用",
        "",
      ].join("\n"),
      onCancel: () => {
        this.closeSession(id);
      },
    });

    const session: ManagedTerminalSession = {
      id,
      hostId: record.id,
      hostName: record.name,
      hostAddress: actualAddress,
      endpointId: established.endpoint.id,
      endpointLabel: established.endpoint.label,
      username: record.username,
      mode,
      activityId: activity.id,
      proxyApplied: proxyInit?.proxyUrl,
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

    const stdoutDecoder = new StringDecoder("utf8");
    const stderrDecoder = new StringDecoder("utf8");

    const emitDecoded = (text: string) => {
      if (!text) return;
      session.lastActivityAt = new Date().toISOString();
      this.appendBuffer(session, text);
      if (session.activityId) {
        const clean = stripAnsiSequences(text);
        if (clean) {
          sshActivityStore.appendTranscript(session.activityId, clean);
        }
      }
      this.emit(session, { type: "output", data: text });
    };

    channel.on("data", (data: Buffer) => {
      emitDecoded(stdoutDecoder.write(data));
    });

    channel.stderr?.on("data", (data: Buffer) => {
      emitDecoded(stderrDecoder.write(data));
    });

    channel.on("close", () => {
      emitDecoded(stdoutDecoder.end());
      emitDecoded(stderrDecoder.end());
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

    // 交互式会话前置 Hook：自动注入主机代理环境变量
    if (proxyInit) {
      try {
        channel.write(proxyInit.command);
      } catch {
        // ignore
      }
    }

    return this.toInfo(session);
  }

  private markClosed(sessionId: string, reason: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    if (session.status !== "closed") {
      session.status = "closed";
      if (session.activityId) {
        sshActivityStore.appendTranscript(
          session.activityId,
          `\n[${new Date().toLocaleTimeString("zh-CN", { hour12: false })}] [会话结束] ${reason}\n`,
        );
        sshActivityStore.closeActivity(session.activityId, {
          status: "closed",
          error: reason,
        });
      }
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

  /**
   * 在已建立的真实交互式 SSH 终端会话中执行一条命令并捕获其输出与退出码。
   * 用户在前端 xterm.js 中可实时看到 AI 输入的命令与完整执行过程。
   */
  async runCommandInSession(
    sessionId: string,
    command: string,
    options?: {
      timeoutMs?: number;
      signal?: AbortSignal;
      onChunk?: (cleanChunk: string) => void;
    },
  ): Promise<TerminalCommandExecutionResult> {
    const session = this.sessions.get(sessionId);
    if (!session || session.status !== "ready") {
      throw new Error("目标终端会话尚未就绪或已关闭，请重新打开终端。");
    }

    const trimmedCommand = command.trim();
    if (!trimmedCommand) {
      throw new Error("执行命令不能为空。");
    }

    const timeoutMs = Math.max(3_000, Math.min(120_000, options?.timeoutMs ?? 25_000));
    const token = randomBytes(5).toString("hex");
    const doneRegex = new RegExp(`__HNC_DONE_${token}:(-?\\d+)__`);
    const markerLineRegex = new RegExp(`.*__HNC_DONE_${token}[^\\n]*\\n?`, "g");
    const startedAt = Date.now();

    return new Promise<TerminalCommandExecutionResult>((resolve, reject) => {
      let rawCaptured = "";
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;

      const finish = (result: { exitCode: number | null; timedOut: boolean; aborted: boolean }) => {
        if (settled) return;
        settled = true;
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        options?.signal?.removeEventListener("abort", handleAbort);
        session.listeners.delete(listener);

        let cleaned = stripAnsiSequences(rawCaptured).replace(markerLineRegex, "");
        // 清理首行命令回显（若存在）
        const firstLine = trimmedCommand.split("\n")[0]?.trim() ?? "";
        const lines = cleaned.split("\n");
        if (lines.length > 0 && firstLine && lines[0]?.includes(firstLine)) {
          lines.shift();
        }
        // 清理末尾可能紧跟的空行与孤立 shell 提示符行
        while (lines.length > 0 && !lines[lines.length - 1]?.trim()) {
          lines.pop();
        }
        cleaned = lines.join("\n").trim();

        const { text, truncated } = truncateForAi(cleaned);
        resolve({
          command: trimmedCommand,
          output: text,
          exitCode: result.exitCode,
          durationMs: Date.now() - startedAt,
          timedOut: result.timedOut,
          aborted: result.aborted,
          truncated,
        });
      };

      const handleAbort = () => {
        try {
          if (session.status === "ready") {
            session.channel.write("\x03");
          }
        } catch {
          // ignore
        }
        finish({ exitCode: null, timedOut: false, aborted: true });
      };

      const listener: SessionListener = (event) => {
        if (settled) return;
        if (event.type === "closed") {
          finish({ exitCode: null, timedOut: false, aborted: true });
          return;
        }
        if (event.type !== "output") return;

        rawCaptured += event.data;
        if (rawCaptured.length > MAX_CAPTURE_CHARS) {
          rawCaptured = rawCaptured.slice(rawCaptured.length - MAX_CAPTURE_CHARS);
        }

        const cleanChunk = stripAnsiSequences(event.data).replace(markerLineRegex, "");
        if (cleanChunk) {
          options?.onChunk?.(cleanChunk);
        }

        const cleanSoFar = stripAnsiSequences(rawCaptured);
        const match = doneRegex.exec(cleanSoFar);
        if (match) {
          const parsedCode = Number.parseInt(match[1] ?? "0", 10);
          finish({
            exitCode: Number.isFinite(parsedCode) ? parsedCode : 0,
            timedOut: false,
            aborted: false,
          });
        }
      };

      if (options?.signal?.aborted) {
        reject(new Error("命令执行已被取消。"));
        return;
      }

      options?.signal?.addEventListener("abort", handleAbort, { once: true });
      session.listeners.add(listener);

      timer = setTimeout(() => {
        if (settled) return;
        try {
          if (session.status === "ready") {
            session.channel.write("\x03");
          }
        } catch {
          // ignore
        }
        setTimeout(() => {
          finish({ exitCode: null, timedOut: true, aborted: false });
        }, 300);
      }, timeoutMs);

      try {
        session.lastActivityAt = new Date().toISOString();
        const payload = `${trimmedCommand}\nprintf '\\n__HNC_DONE_${token}:%d__\\n' "$?"\n`;
        session.channel.write(payload);
      } catch (err) {
        session.listeners.delete(listener);
        if (timer !== null) clearTimeout(timer);
        options?.signal?.removeEventListener("abort", handleAbort);
        reject(err instanceof Error ? err : new Error("写入终端会话失败。"));
      }
    });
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

  closeAllSessions(reason = "系统正在导入备份配置，终端会话已自动关闭。"): void {
    for (const id of Array.from(this.sessions.keys())) {
      this.closeSession(id, reason);
    }
  }
}

export const sshSessionManager: SshTerminalSessionManager = new SshTerminalSessionManager();
