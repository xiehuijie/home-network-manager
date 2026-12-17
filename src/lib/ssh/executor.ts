import { StringDecoder } from "node:string_decoder";
import type { Client, ClientChannel } from "ssh2";

import { sshActivityStore } from "./activity-store";
import { execSshCommand } from "./client";
import { sshConnectionPool } from "./connection-pool";
import { getEffectiveHostProxy, wrapCommandWithHooks } from "./proxy-hook";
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
      ownedActivityId = act.id;
    }

    const targetActivityId = appendId ?? ownedActivityId!;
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

    sshActivityStore.registerCancelHandler(targetActivityId, () => {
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
              targetActivityId,
              `\n[${formatTime()}] [手动终止] 任务已被用户强制终止\n`,
            );
            sshActivityStore.closeActivity(targetActivityId, {
              status: "cancelled",
              exitCode: 130,
              error: "任务已被用户手动终止",
            });
          };
          signal?.addEventListener("abort", onAbort, { once: true });

          const stdoutDecoder = new StringDecoder("utf8");
          const stderrDecoder = new StringDecoder("utf8");

          const emitText = (text: string) => {
            if (!text) return;
            sshActivityStore.appendTranscript(targetActivityId, text);
            onChunk(text);
          };

          stream.on("data", (data: Buffer) => emitText(stdoutDecoder.write(data)));
          stream.stderr.on("data", (data: Buffer) => emitText(stderrDecoder.write(data)));
          stream.on("close", (code: number | null) => {
            emitText(stdoutDecoder.end());
            emitText(stderrDecoder.end());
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
        targetActivityId,
        `\n[${formatTime()}] <<< 结束 (exit=${result.code ?? 0}, ${durationMs}ms)\n`,
      );
      if (ownedActivityId) {
        sshActivityStore.closeActivity(ownedActivityId, {
          status: (result.code ?? 0) === 0 ? "completed" : "failed",
          exitCode: result.code,
        });
      }
      return result;
    } catch (error) {
      if (userCancelled) {
        onChunk("\n[已终止] 该 SSH 任务已被用户在会话日志中强制终止。\n");
        return { code: 130 };
      }
      const message = error instanceof Error ? error.message : String(error);
      sshActivityStore.appendTranscript(
        targetActivityId,
        `\n[${formatTime()}] [ERROR] ${message}\n`,
      );
      if (ownedActivityId) {
        sshActivityStore.closeActivity(ownedActivityId, {
          status: "failed",
          error: message,
        });
      }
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

/**
 * 为包含多条远程命令的复合任务（例如安装/卸载 + 状态同步、整机软件刷新等）创建一条聚合的父级 SSH 会话记录：
 * - 任务内所有子命令通过 `appendToActivityId` 按时间线依次追加到同一条会话往来中；
 * - 任务结束时统一标记为成功、失败或已终止，避免单次任务产生多条零散会话记录。
 */
export async function runWithTaskActivity<T>(
  hostId: string,
  meta: Omit<SshExecutionMeta, "appendToActivityId"> & { asRoot?: boolean },
  fn: (activityId: string) => Promise<T>,
  extractOutcome?: (value: T) => { ok: boolean; exitCode?: number | null; error?: string },
): Promise<T> {
  const record = getSshHostRecord(hostId);
  if (!record) {
    // 单元测试或 mock 上下文无真实主机记录时，直接执行回调
    return fn("");
  }

  const effectiveProxy = getEffectiveHostProxy(record.proxy);
  const header = [
    `[${formatTime()}] === ${meta.reason} ===`,
    effectiveProxy
      ? `[代理 Hook] 已启用: ${effectiveProxy.url} (no_proxy: ${effectiveProxy.noProxy})`
      : "[代理 Hook] 未启用",
    "",
  ].join("\n");

  const act = sshActivityStore.openActivity({
    hostId: record.id,
    hostName: record.name,
    category: meta.category,
    kind: meta.kind ?? "task",
    reason: meta.reason,
    asRoot: Boolean(meta.asRoot),
    proxyUrl: effectiveProxy?.url,
    metadata: meta.metadata,
    initialTranscript: `${header}\n`,
  });

  const startedMs = Date.now();
  try {
    const result = await fn(act.id);
    const durationMs = Date.now() - startedMs;
    const outcome = extractOutcome ? extractOutcome(result) : { ok: true, exitCode: 0 };
    const current = sshActivityStore.getActivity(act.id);
    if (current?.status === "active") {
      sshActivityStore.appendTranscript(
        act.id,
        `\n[${formatTime()}] === 任务结束 (${outcome.ok ? "成功" : "失败"}, 耗时 ${durationMs}ms) ===\n`,
      );
      sshActivityStore.closeActivity(act.id, {
        status: outcome.ok ? "completed" : "failed",
        exitCode: outcome.exitCode ?? (outcome.ok ? 0 : 1),
        error: outcome.error,
      });
    }
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const current = sshActivityStore.getActivity(act.id);
    if (current?.status === "active") {
      sshActivityStore.appendTranscript(act.id, `\n[${formatTime()}] [ERROR] ${message}\n`);
      sshActivityStore.closeActivity(act.id, {
        status: "failed",
        error: message,
      });
    }
    throw err;
  }
}
