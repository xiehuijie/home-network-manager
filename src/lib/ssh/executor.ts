import type { Client, ClientChannel } from "ssh2";

import { sshActivityStore } from "./activity-store";
import { execSshCommand } from "./client";
import { sshConnectionPool } from "./connection-pool";
import { wrapCommandWithHooks } from "./proxy-hook";
import { getSshHostRecord } from "./store";
import type { SshExecutionMeta } from "./types";

export type SshExecOptions = {
  asRoot?: boolean;
  skipProxy?: boolean;
  meta?: SshExecutionMeta;
};

export type SshExecStreamOptions = SshExecOptions & {
  signal?: AbortSignal;
};

function formatTime(): string {
  return new Date().toLocaleTimeString("zh-CN", { hour12: false });
}

function summarizeCommand(raw: string): string {
  const firstNonEmpty = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0 && !line.startsWith("#"));
  const text = firstNonEmpty ?? raw.trim();
  return text.length > 220 ? `${text.slice(0, 220)}…` : text;
}

/**
 * 统一的 SSH 命令执行与前置 Hook 总线：
 * - 自动注入主机代理前置 Hook（含 sudo 提权内部透传）；
 * - 全量记录每次执行的命令、实时输出、退出码与耗时至 SshActivityStore；
 * - 所有操作统一经过 SshConnectionPool（建连去重 + 单主机并发槽 + 断线自动重连）。
 */
export class SshExecutor {
  async exec(
    hostId: string,
    command: string,
    options?: SshExecOptions,
  ): Promise<{ stdout: string; stderr: string; code: number | null }> {
    const record = getSshHostRecord(hostId);
    if (!record) {
      throw new Error("未找到指定的主机配置。");
    }

    const { wrappedCommand, appliedProxyUrl } = wrapCommandWithHooks(command, {
      asRoot: options?.asRoot,
      proxy: record.proxy,
      skipProxy: options?.skipProxy,
    });

    const meta: SshExecutionMeta = options?.meta ?? {
      category: "other",
      reason: "执行远程命令",
    };
    const preview = summarizeCommand(command);
    const startedMs = Date.now();

    const appendId = meta.appendToActivityId;
    let ownedActivityId: string | null = null;

    if (appendId) {
      sshActivityStore.appendTranscript(
        appendId,
        `\n[${formatTime()}] >>> ${meta.reason}${appliedProxyUrl ? ` [代理: ${appliedProxyUrl}]` : ""}\n$ ${preview}\n`,
      );
    } else {
      const header = [
        `[${formatTime()}] === ${meta.reason} ===`,
        appliedProxyUrl ? `[代理 Hook] 已生效: ${appliedProxyUrl}` : "[代理 Hook] 未启用",
        `$ ${command.trim()}`,
        "",
      ].join("\n");
      const act = sshActivityStore.openActivity({
        hostId: record.id,
        hostName: record.name,
        category: meta.category,
        kind: meta.kind ?? "task",
        reason: meta.reason,
        commandPreview: preview,
        asRoot: Boolean(options?.asRoot || command.includes("sudo -n sh -c '")),
        proxyUrl: appliedProxyUrl,
        metadata: meta.metadata,
        initialTranscript: `${header}\n`,
      });
      ownedActivityId = act.id;
    }

    const targetActivityId = appendId ?? ownedActivityId;

    try {
      const res = await sshConnectionPool.withHostExecSlot(hostId, async () => {
        const usedClient = await sshConnectionPool.ensureClient(record);
        try {
          return await execSshCommand(usedClient, wrappedCommand);
        } catch {
          sshConnectionPool.invalidateClientIfSame(hostId, usedClient);
          const retryClient = await sshConnectionPool.ensureClient(record);
          return execSshCommand(retryClient, wrappedCommand);
        }
      });

      const durationMs = Date.now() - startedMs;
      if (targetActivityId) {
        if (res.stdout) {
          sshActivityStore.appendTranscript(targetActivityId, res.stdout);
          if (!res.stdout.endsWith("\n")) {
            sshActivityStore.appendTranscript(targetActivityId, "\n");
          }
        }
        if (res.stderr) {
          sshActivityStore.appendTranscript(targetActivityId, `[stderr]\n${res.stderr}`);
          if (!res.stderr.endsWith("\n")) {
            sshActivityStore.appendTranscript(targetActivityId, "\n");
          }
        }
        sshActivityStore.appendTranscript(
          targetActivityId,
          `[${formatTime()}] <<< 完成 (exit=${res.code ?? 0}, ${durationMs}ms)\n`,
        );
      }

      if (ownedActivityId) {
        sshActivityStore.closeActivity(ownedActivityId, {
          status: (res.code ?? 0) === 0 ? "completed" : "failed",
          exitCode: res.code,
          error: (res.code ?? 0) !== 0 ? res.stderr.trim().slice(0, 300) || undefined : undefined,
        });
      }

      return res;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (targetActivityId) {
        sshActivityStore.appendTranscript(
          targetActivityId,
          `[${formatTime()}] [ERROR] ${message}\n`,
        );
      }
      if (ownedActivityId) {
        sshActivityStore.closeActivity(ownedActivityId, {
          status: "failed",
          error: message,
        });
      }
      throw error;
    }
  }

  async execStream(
    hostId: string,
    command: string,
    onChunk: (chunk: string) => void,
    options?: SshExecStreamOptions,
  ): Promise<{ code: number | null }> {
    const record = getSshHostRecord(hostId);
    if (!record) {
      throw new Error("未找到指定的主机配置。");
    }

    const { wrappedCommand, appliedProxyUrl } = wrapCommandWithHooks(command, {
      asRoot: options?.asRoot,
      proxy: record.proxy,
      skipProxy: options?.skipProxy,
    });

    const meta: SshExecutionMeta = options?.meta ?? {
      category: "other",
      reason: "执行流式远程命令",
    };
    const preview = summarizeCommand(command);
    const startedMs = Date.now();

    const header = [
      `[${formatTime()}] === ${meta.reason} ===`,
      appliedProxyUrl ? `[代理 Hook] 已生效: ${appliedProxyUrl}` : "[代理 Hook] 未启用",
      `$ ${preview}`,
      "",
    ].join("\n");

    const act = sshActivityStore.openActivity({
      hostId: record.id,
      hostName: record.name,
      category: meta.category,
      kind: meta.kind ?? "task",
      reason: meta.reason,
      commandPreview: preview,
      asRoot: Boolean(options?.asRoot || command.includes("sudo -n sh -c '")),
      proxyUrl: appliedProxyUrl,
      metadata: meta.metadata,
      initialTranscript: `${header}\n`,
    });

    const signal = options?.signal;
    let userCancelled = false;
    let activeStream: ClientChannel | null = null;

    const killActiveStream = () => {
      const ch = activeStream;
      if (!ch) return;
      try {
        ch.signal("TERM");
      } catch {
        // ignore
      }
      try {
        ch.close();
      } catch {
        // ignore
      }
      try {
        ch.destroy();
      } catch {
        // ignore
      }
    };

    sshActivityStore.registerCancelHandler(act.id, () => {
      userCancelled = true;
      killActiveStream();
    });

    const execOnce = (client: Client) =>
      new Promise<{ code: number | null }>((resolve, reject) => {
        if (userCancelled) {
          resolve({ code: 130 });
          return;
        }
        client.exec(wrappedCommand, (err, stream) => {
          if (err) {
            reject(err);
            return;
          }
          activeStream = stream;
          if (userCancelled) {
            killActiveStream();
          }

          const onAbort = () => {
            userCancelled = true;
            killActiveStream();
            sshActivityStore.appendTranscript(
              act.id,
              `\n[${formatTime()}] [手动终止] 任务已被用户强制终止\n`,
            );
            sshActivityStore.closeActivity(act.id, {
              status: "cancelled",
              exitCode: 130,
              error: "任务已被用户手动终止",
            });
          };
          signal?.addEventListener("abort", onAbort, { once: true });

          const forwardChunk = (data: Buffer) => {
            const text = data.toString("utf8");
            sshActivityStore.appendTranscript(act.id, text);
            onChunk(text);
          };

          stream.on("data", forwardChunk);
          stream.stderr.on("data", forwardChunk);
          stream.on("close", (code: number | null) => {
            if (activeStream === stream) {
              activeStream = null;
            }
            signal?.removeEventListener("abort", onAbort);
            resolve({ code });
          });
        });
      });

    try {
      const result = await sshConnectionPool.withHostExecSlot(hostId, async () => {
        const usedClient = await sshConnectionPool.ensureClient(record);
        try {
          return await execOnce(usedClient);
        } catch {
          if (userCancelled) {
            return { code: 130 };
          }
          sshConnectionPool.invalidateClientIfSame(hostId, usedClient);
          const retryClient = await sshConnectionPool.ensureClient(record);
          return execOnce(retryClient);
        }
      });

      const durationMs = Date.now() - startedMs;
      if (userCancelled) {
        onChunk("\n[已终止] 该 SSH 任务已被用户在会话日志中强制终止。\n");
        return { code: result.code ?? 130 };
      }
      sshActivityStore.appendTranscript(
        act.id,
        `\n[${formatTime()}] <<< 结束 (exit=${result.code ?? 0}, ${durationMs}ms)\n`,
      );
      sshActivityStore.closeActivity(act.id, {
        status: (result.code ?? 0) === 0 ? "completed" : "failed",
        exitCode: result.code,
      });
      return result;
    } catch (error) {
      if (userCancelled) {
        onChunk("\n[已终止] 该 SSH 任务已被用户在会话日志中强制终止。\n");
        return { code: 130 };
      }
      const message = error instanceof Error ? error.message : String(error);
      sshActivityStore.appendTranscript(act.id, `\n[${formatTime()}] [ERROR] ${message}\n`);
      sshActivityStore.closeActivity(act.id, {
        status: "failed",
        error: message,
      });
      throw error;
    }
  }

  async openTcpStream(
    hostId: string,
    dstHost: string,
    dstPort: number,
    options?: { meta?: SshExecutionMeta },
  ): Promise<ClientChannel> {
    const record = getSshHostRecord(hostId);
    if (!record) {
      throw new Error("未找到指定的主机配置。");
    }

    const forwardOnce = (client: Client) =>
      new Promise<ClientChannel>((resolve, reject) => {
        client.forwardOut("127.0.0.1", 0, dstHost, dstPort, (err, stream) => {
          if (err) {
            reject(err);
            return;
          }
          resolve(stream);
        });
      });

    const meta: SshExecutionMeta = options?.meta ?? {
      category: "tunnel",
      kind: "session",
      reason: `内网服务 TCP 转发 → ${dstHost}:${dstPort}`,
      metadata: {
        action: "TCP 转发",
        target: `${dstHost}:${dstPort}`,
      },
    };

    const act = sshActivityStore.openActivity({
      hostId: record.id,
      hostName: record.name,
      category: meta.category,
      kind: meta.kind ?? "session",
      reason: meta.reason,
      commandPreview: `forwardOut ${dstHost}:${dstPort}`,
      metadata: meta.metadata ?? {
        action: "TCP 转发",
        target: `${dstHost}:${dstPort}`,
      },
      initialTranscript: `[${formatTime()}] 开启 TCP 转发通道 → ${dstHost}:${dstPort}\n`,
    });

    try {
      const usedClient = await sshConnectionPool.ensureClient(record);
      let channel: ClientChannel;
      try {
        channel = await forwardOnce(usedClient);
      } catch {
        sshConnectionPool.invalidateClientIfSame(hostId, usedClient);
        const freshClient = await sshConnectionPool.ensureClient(record);
        channel = await forwardOnce(freshClient);
      }

      sshActivityStore.registerCancelHandler(act.id, () => {
        try {
          channel.close();
          channel.destroy();
        } catch {
          // ignore
        }
      });

      let bytesRx = 0;
      channel.on("data", (buf: Buffer) => {
        bytesRx += buf.byteLength;
      });
      channel.once("close", () => {
        sshActivityStore.appendTranscript(
          act.id,
          `[${formatTime()}] 通道已关闭（接收约 ${bytesRx} 字节）\n`,
        );
        sshActivityStore.closeActivity(act.id, { status: "closed" });
      });
      channel.once("error", (err: Error) => {
        sshActivityStore.appendTranscript(act.id, `[${formatTime()}] [ERROR] ${err.message}\n`);
        sshActivityStore.closeActivity(act.id, { status: "failed", error: err.message });
      });

      return channel;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      sshActivityStore.appendTranscript(act.id, `[${formatTime()}] [ERROR] ${message}\n`);
      sshActivityStore.closeActivity(act.id, { status: "failed", error: message });
      throw error;
    }
  }
}

export const sshExecutor = new SshExecutor();
