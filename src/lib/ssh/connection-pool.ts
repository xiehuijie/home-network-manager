import type { Client } from "ssh2";

import { sshActivityStore } from "./activity-store";
import { connectSshHost } from "./client";
import { getEffectiveHostProxy } from "./proxy-hook";
import { formatEndpointHostPort } from "./endpoints";
import type { SshEndpointAttempt, SshHostRecord } from "./types";

const MAX_CONCURRENT_EXECS_PER_HOST = 4;

type PoolEntry = {
  hostId: string;
  hostName: string;
  client: Client | null;
  connectPromise: Promise<Client> | null;
  endpointId: string | null;
  lastAttempts: SshEndpointAttempt[];
  keepaliveActivityId: string | null;
  activeExecs: number;
  execWaiters: Array<() => void>;
  onDisconnectCallbacks: Set<(reason: string) => void>;
};

const globalForPool = globalThis as unknown as {
  __hncSshPoolEntries?: Map<string, PoolEntry>;
};

const sharedPoolEntries =
  globalForPool.__hncSshPoolEntries ?? (globalForPool.__hncSshPoolEntries = new Map());

function formatTimeStamp(): string {
  return new Date().toLocaleTimeString("zh-CN", { hour12: false });
}

/**
 * 全局统一的 SSH 长连接池：
 * - 单主机连接复用、建连并发去重（ensureClient）与单主机并发 exec 信号量（保护 OpenSSH MaxSessions=10）；
 * - 自动将每条长连接的生命周期映射到 SshActivityStore 的 `host_keepalive` 活跃会话，支持实时只读查看；
 * - 仅将底层连接 Map 存放在 globalThis，类方法随开发态 HMR 自动刷新。
 */
export class SshConnectionPool {
  private readonly entries: Map<string, PoolEntry>;

  constructor(entries?: Map<string, PoolEntry>) {
    this.entries = entries ?? sharedPoolEntries;
  }

  private getOrCreateEntry(hostId: string, hostName = ""): PoolEntry {
    let entry = this.entries.get(hostId);
    if (!entry) {
      entry = {
        hostId,
        hostName,
        client: null,
        connectPromise: null,
        endpointId: null,
        lastAttempts: [],
        keepaliveActivityId: null,
        activeExecs: 0,
        execWaiters: [],
        onDisconnectCallbacks: new Set(),
      };
      this.entries.set(hostId, entry);
    } else if (hostName) {
      entry.hostName = hostName;
    }
    return entry;
  }

  onHostDisconnect(hostId: string, callback: (reason: string) => void): () => void {
    const entry = this.getOrCreateEntry(hostId);
    entry.onDisconnectCallbacks.add(callback);
    return () => {
      entry.onDisconnectCallbacks.delete(callback);
    };
  }

  hasActiveClient(hostId: string): boolean {
    return Boolean(this.entries.get(hostId)?.client);
  }

  getActiveEndpointId(hostId: string): string | null {
    return this.entries.get(hostId)?.endpointId ?? null;
  }

  getLastAttempts(hostId: string): SshEndpointAttempt[] {
    return this.entries.get(hostId)?.lastAttempts ?? [];
  }

  getKeepaliveActivityId(hostId: string): string | null {
    return this.entries.get(hostId)?.keepaliveActivityId ?? null;
  }

  private closeKeepaliveActivity(entry: PoolEntry, reason: string): void {
    if (!entry.keepaliveActivityId) return;
    const actId = entry.keepaliveActivityId;
    entry.keepaliveActivityId = null;
    sshActivityStore.appendTranscript(actId, `\n[${formatTimeStamp()}] [断开] ${reason}\n`);
    sshActivityStore.closeActivity(actId, {
      status: "closed",
      error: reason,
    });
  }

  private attachClientLifecycle(entry: PoolEntry, client: Client): void {
    const handleDrop = (reason: string) => {
      if (entry.client !== client) return;
      entry.client = null;
      entry.endpointId = null;
      this.closeKeepaliveActivity(entry, reason);
      for (const cb of entry.onDisconnectCallbacks) {
        try {
          cb(reason);
        } catch {
          // ignore
        }
      }
    };

    client.on("close", () => handleDrop("SSH 长连接已关闭"));
    client.on("end", () => handleDrop("远端主动结束 SSH 长连接"));
    client.on("error", (err) => handleDrop(err.message || "SSH 长连接异常中断"));
  }

  async ensureClient(record: SshHostRecord, timeoutMs = 10_000): Promise<Client> {
    const entry = this.getOrCreateEntry(record.id, record.name);
    if (entry.client) return entry.client;
    if (entry.connectPromise) return entry.connectPromise;

    const promise = (async (): Promise<Client> => {
      const established = await connectSshHost(record, {
        allowUntrustedForProbe: false,
        timeoutMs,
      });
      entry.client = established.client;
      entry.endpointId = established.endpoint.id;
      entry.lastAttempts = established.attempts;
      const actualAddress = formatEndpointHostPort(
        established.endpoint.host,
        established.endpoint.port,
      );

      const effectiveProxy = getEffectiveHostProxy(record.proxy);
      const header = [
        `[${formatTimeStamp()}] === SSH 长连接已建立 (${record.username}@${actualAddress}) ===`,
        effectiveProxy
          ? `[代理 Hook] 已启用: ${effectiveProxy.url} (no_proxy: ${effectiveProxy.noProxy})`
          : "[代理 Hook] 未启用（直连）",
        "",
      ].join("\n");

      const activity = sshActivityStore.openActivity({
        hostId: record.id,
        hostName: record.name,
        category: "host",
        kind: "session",
        reason: `后台长连接与保活通道 (${record.username}@${actualAddress})`,
        proxyUrl: effectiveProxy?.url,
        metadata: {
          action: "保活长连接",
        },
        initialTranscript: `${header}\n`,
        onCancel: () => {
          this.invalidateHost(record.id, "用户手动断开后台保活长连接");
        },
      });
      entry.keepaliveActivityId = activity.id;

      this.attachClientLifecycle(entry, established.client);
      return established.client;
    })();

    entry.connectPromise = promise;
    try {
      return await promise;
    } finally {
      if (entry.connectPromise === promise) {
        entry.connectPromise = null;
      }
    }
  }

  async withHostExecSlot<T>(hostId: string, fn: () => Promise<T>): Promise<T> {
    const entry = this.getOrCreateEntry(hostId);
    if (entry.activeExecs >= MAX_CONCURRENT_EXECS_PER_HOST) {
      await new Promise<void>((resolve) => {
        entry.execWaiters.push(resolve);
      });
    }
    entry.activeExecs += 1;
    try {
      return await fn();
    } finally {
      entry.activeExecs = Math.max(0, entry.activeExecs - 1);
      const next = entry.execWaiters.shift();
      if (next) next();
    }
  }

  invalidateClientIfSame(
    hostId: string,
    failedClient: Client,
    reason = "通道异常，正在重连",
  ): void {
    const entry = this.entries.get(hostId);
    if (!entry || entry.client !== failedClient) return;
    entry.client = null;
    try {
      failedClient.end();
    } catch {
      // ignore
    }
    this.closeKeepaliveActivity(entry, reason);
  }

  invalidateHost(hostId: string, reason = "主机配置已变更，重置长连接"): void {
    const entry = this.entries.get(hostId);
    if (!entry) return;
    const oldClient = entry.client;
    entry.client = null;
    if (oldClient) {
      try {
        oldClient.end();
      } catch {
        // ignore
      }
    }
    this.closeKeepaliveActivity(entry, reason);
  }

  removeHost(hostId: string): void {
    this.invalidateHost(hostId, "主机已删除，关闭长连接");
    this.entries.delete(hostId);
  }

  dispose(): void {
    for (const hostId of Array.from(this.entries.keys())) {
      this.invalidateHost(hostId, "连接池已销毁");
    }
    this.entries.clear();
  }
}

export const sshConnectionPool = new SshConnectionPool();
