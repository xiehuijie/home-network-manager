import type { Client, ClientChannel } from "ssh2";

import { connectSshHost, execSshCommand } from "./client";
import { getSshHostRecord, listSshHostRecords } from "./store";
import { saveSshHostTelemetry, getHostTelemetry } from "./telemetry-store";
import type { SshHostRecord, SshHostRuntimeStatus, SshHostTelemetry } from "./types";

/**
 * 兼容标准 Linux（Debian/Ubuntu/CentOS/PVE/Synology）与精简 BusyBox/OpenWrt 的单次采集脚本。
 * 输出采用固定 `KEY=VALUE` 行格式，单次 exec 即可拿到所有核心指标。
 */
const TELEMETRY_PROBE_SCRIPT = [
  'OS=$(. /etc/os-release 2>/dev/null && printf "%s" "$PRETTY_NAME")',
  String.raw`[ -z "$OS" ] && OS=$(cat /etc/openwrt_release 2>/dev/null | sed -n "s/^DISTRIB_DESCRIPTION=['\"]\?\([^\"']*\)['\"]\?$/\1/p" | head -n1)`,
  '[ -z "$OS" ] && OS=$(uname -sr 2>/dev/null)',
  "KERNEL=$(uname -srm 2>/dev/null)",
  "UPTIME=$(cut -d. -f1 /proc/uptime 2>/dev/null)",
  'LOAD=$(cut -d" " -f1 /proc/loadavg 2>/dev/null)',
  'MEM_TOTAL=$(awk "/^MemTotal:/ {print \\$2}" /proc/meminfo 2>/dev/null)',
  'MEM_AVAIL=$(awk "/^MemAvailable:/ {print \\$2}" /proc/meminfo 2>/dev/null)',
  'if [ -z "$MEM_AVAIL" ]; then MEM_AVAIL=$(awk "/^(MemFree|Buffers|Cached):/ {s+=\\$2} END {print s}" /proc/meminfo 2>/dev/null); fi',
  'DISK=$(df -kP / 2>/dev/null | awk "NR==2 {print \\$2\\" \\"\\$3}")',
  'IPS=$(ip -o -4 addr show scope global 2>/dev/null | awk "{print \\$4}" | cut -d/ -f1 | tr "\\n" "," || hostname -I 2>/dev/null | tr " " ",")',
  'NICS=$(ls -1 /sys/class/net 2>/dev/null | grep -vx "lo" | wc -l | tr -d " ")',
  'printf "OS=%s\\nKERNEL=%s\\nUPTIME=%s\\nLOAD=%s\\nMEM_TOTAL=%s\\nMEM_AVAIL=%s\\nDISK=%s\\nIPS=%s\\nNICS=%s\\n" "$OS" "$KERNEL" "$UPTIME" "$LOAD" "$MEM_TOTAL" "$MEM_AVAIL" "$DISK" "$IPS" "$NICS"',
].join("; ");

export function parseTelemetryOutput(raw: string, collectedAt: string): SshHostTelemetry {
  const map = new Map<string, string>();
  for (const line of raw.split(/\r?\n/)) {
    const idx = line.indexOf("=");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim();
    map.set(key, value);
  }

  const osVersion = map.get("OS") || undefined;
  const kernel = map.get("KERNEL") || undefined;

  const uptimeRaw = Number(map.get("UPTIME"));
  const uptimeSeconds =
    Number.isFinite(uptimeRaw) && uptimeRaw >= 0 ? Math.floor(uptimeRaw) : undefined;

  const loadAvg1m = map.get("LOAD") || undefined;

  const memTotalKb = Number(map.get("MEM_TOTAL"));
  const memAvailKb = Number(map.get("MEM_AVAIL"));
  let memoryTotalMb: number | undefined;
  let memoryUsedMb: number | undefined;
  if (Number.isFinite(memTotalKb) && memTotalKb > 0) {
    memoryTotalMb = Math.round(memTotalKb / 1024);
    if (Number.isFinite(memAvailKb) && memAvailKb >= 0) {
      memoryUsedMb = Math.max(0, Math.round((memTotalKb - memAvailKb) / 1024));
    }
  }

  const diskParts = (map.get("DISK") ?? "").split(/\s+/).filter(Boolean);
  let diskTotalGb: number | undefined;
  let diskUsedGb: number | undefined;
  if (diskParts.length >= 2) {
    const totalKb = Number(diskParts[0]);
    const usedKb = Number(diskParts[1]);
    if (Number.isFinite(totalKb) && totalKb > 0) {
      diskTotalGb = Number((totalKb / 1024 / 1024).toFixed(1));
      if (Number.isFinite(usedKb) && usedKb >= 0) {
        diskUsedGb = Number((usedKb / 1024 / 1024).toFixed(1));
      }
    }
  }

  const ipAddresses = Array.from(
    new Set(
      (map.get("IPS") ?? "")
        .split(/[,\s]+/)
        .map((ip) => ip.trim())
        .filter((ip) => ip.length > 0 && ip !== "127.0.0.1"),
    ),
  );

  const nicsRaw = Number(map.get("NICS"));
  const nicCount = Number.isFinite(nicsRaw) && nicsRaw >= 0 ? Math.floor(nicsRaw) : undefined;

  return {
    osVersion,
    kernel,
    uptimeSeconds,
    ipAddresses,
    nicCount,
    memoryTotalMb,
    memoryUsedMb,
    diskTotalGb,
    diskUsedGb,
    loadAvg1m,
    collectedAt,
  };
}

type MonitorEntry = {
  hostId: string;
  client: Client | null;
  status: SshHostRuntimeStatus["status"];
  lastCheckedAt?: string;
  error?: string;
  telemetry?: SshHostTelemetry;
  inflight: Promise<SshHostRuntimeStatus> | null;
  /** 建连并发去重，防止多路并发命令同时触发重复握手并互相覆盖 client */
  connectPromise: Promise<Client> | null;
  /** 单主机并发 SSH exec 通道计数与等待队列（严格低于 OpenSSH 默认 MaxSessions=10） */
  activeExecs: number;
  execWaiters: Array<() => void>;
};

const POLL_INTERVAL_MS = 60_000;
const MAX_CONCURRENT_EXEC_PER_HOST = 4;

const MONITOR_VERSION = 6;

class SshHostMonitor {
  readonly version = MONITOR_VERSION;
  private readonly entries = new Map<string, MonitorEntry>();
  private readonly pollTimer: ReturnType<typeof setInterval>;
  private started = false;

  constructor() {
    this.pollTimer = setInterval(() => {
      void this.refreshAllHosts();
    }, POLL_INTERVAL_MS);
    this.pollTimer.unref?.();
  }

  dispose(): void {
    clearInterval(this.pollTimer);
    for (const entry of Array.from(this.entries.values())) {
      this.closeEntryClient(entry);
    }
    this.entries.clear();
  }

  /**
   * 确保后台巡检已启动：首次访问接口时立即异步唤醒对所有已配置主机的连接与采集。
   */
  ensureStarted(): void {
    if (this.started) return;
    this.started = true;
    void this.refreshAllHosts();
  }

  private getOrCreateEntry(record: SshHostRecord): MonitorEntry {
    let entry = this.entries.get(record.id);
    if (!entry) {
      entry = {
        hostId: record.id,
        client: null,
        status: "offline",
        telemetry: getHostTelemetry(record.id),
        inflight: null,
        connectPromise: null,
        activeExecs: 0,
        execWaiters: [],
      };
      this.entries.set(record.id, entry);
    } else if (!entry.telemetry) {
      entry.telemetry = getHostTelemetry(record.id);
    }
    return entry;
  }

  private toRuntimeStatus(entry: MonitorEntry): SshHostRuntimeStatus {
    return {
      hostId: entry.hostId,
      status: entry.status,
      lastCheckedAt: entry.lastCheckedAt,
      error: entry.error,
      telemetry: entry.telemetry,
    };
  }

  private attachClientLifecycle(entry: MonitorEntry, client: Client): void {
    const onDisconnect = () => {
      if (entry.client === client) {
        entry.client = null;
        entry.status = "offline";
      }
    };
    client.on("close", onDisconnect);
    client.on("end", onDisconnect);
    client.on("error", (err) => {
      if (entry.client === client) {
        entry.client = null;
        entry.status = "offline";
        entry.error = err.message || "SSH 保活连接断开";
      }
    });
  }

  private closeEntryClient(entry: MonitorEntry): void {
    if (entry.client) {
      const client = entry.client;
      entry.client = null;
      try {
        client.end();
      } catch {
        // ignore
      }
    }
  }

  /**
   * 立即返回当前内存/历史状态快照（不阻塞 HTTP GET）。
   */
  getStatusesSnapshot(): Record<string, SshHostRuntimeStatus> {
    this.ensureStarted();
    const records = listSshHostRecords();
    const activeIds = new Set(records.map((r) => r.id));

    // 清理已删除主机的残留保活连接
    for (const [id, entry] of Array.from(this.entries.entries())) {
      if (!activeIds.has(id)) {
        this.closeEntryClient(entry);
        this.entries.delete(id);
      }
    }

    const result: Record<string, SshHostRuntimeStatus> = {};
    for (const record of records) {
      const entry = this.getOrCreateEntry(record);
      result[record.id] = this.toRuntimeStatus(entry);
    }
    return result;
  }

  /**
   * 采集单台主机：若已有存活的 SSH 长连接则直接复用执行 exec；否则自动重连并保持连接。
   */
  async refreshHost(hostId: string, forceReconnect = false): Promise<SshHostRuntimeStatus | null> {
    const record = getSshHostRecord(hostId);
    if (!record) {
      const existing = this.entries.get(hostId);
      if (existing) {
        this.closeEntryClient(existing);
        this.entries.delete(hostId);
      }
      return null;
    }

    const entry = this.getOrCreateEntry(record);
    if (entry.inflight) {
      return entry.inflight;
    }

    const task = (async (): Promise<SshHostRuntimeStatus> => {
      if (forceReconnect) {
        this.closeEntryClient(entry);
      }

      if (!entry.client) {
        entry.status = "connecting";
      }

      const checkedAt = new Date().toISOString();
      entry.lastCheckedAt = checkedAt;

      try {
        if (!entry.client) {
          const established = await connectSshHost(record, {
            allowUntrustedForProbe: false,
            timeoutMs: 8_000,
          });
          entry.client = established.client;
          this.attachClientLifecycle(entry, established.client);
        }

        const execResult = await execSshCommand(entry.client, TELEMETRY_PROBE_SCRIPT);
        const collectedAt = new Date().toISOString();
        const telemetry = parseTelemetryOutput(execResult.stdout, collectedAt);
        const hasAnyMetric = Boolean(
          telemetry.osVersion ||
          telemetry.kernel ||
          telemetry.uptimeSeconds !== undefined ||
          telemetry.memoryTotalMb !== undefined ||
          telemetry.diskTotalGb !== undefined ||
          telemetry.ipAddresses.length > 0,
        );

        entry.status = "online";
        entry.error = undefined;
        // 若本次 exec 意外返回空输出，保留上一次有效历史快照，避免覆盖成空对象
        if (hasAnyMetric) {
          entry.telemetry = telemetry;
          void saveSshHostTelemetry(record.id, telemetry).catch(() => undefined);
        }
        entry.lastCheckedAt = collectedAt;
      } catch (err) {
        this.closeEntryClient(entry);
        entry.status = "offline";
        entry.error = err instanceof Error ? err.message : "无法连接到主机";
        entry.lastCheckedAt = new Date().toISOString();
      }

      return this.toRuntimeStatus(entry);
    })();

    entry.inflight = task;
    try {
      return await task;
    } finally {
      if (entry.inflight === task) {
        entry.inflight = null;
      }
    }
  }

  private async withHostExecSlot<T>(entry: MonitorEntry, fn: () => Promise<T>): Promise<T> {
    if (entry.activeExecs >= MAX_CONCURRENT_EXEC_PER_HOST) {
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

  private async ensureEntryClient(entry: MonitorEntry, record: SshHostRecord): Promise<Client> {
    if (entry.client) return entry.client;
    if (entry.connectPromise) return entry.connectPromise;

    const promise = (async (): Promise<Client> => {
      const established = await connectSshHost(record, {
        allowUntrustedForProbe: false,
        timeoutMs: 10_000,
      });
      entry.client = established.client;
      entry.status = "online";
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

  /**
   * 在指定主机的保活 SSH 连接上执行单条远程命令（若尚未建连则自动建立并纳入保活池）。
   * 内置单主机并发信号量（最多 4 路并发 exec）与建连去重，避免批量探测时触发 OpenSSH MaxSessions=10 拒绝通道。
   */
  async runCommandOnHost(
    hostId: string,
    command: string,
  ): Promise<{ stdout: string; stderr: string; code: number | null }> {
    const record = getSshHostRecord(hostId);
    if (!record) {
      throw new Error("未找到指定的主机配置。");
    }

    const entry = this.getOrCreateEntry(record);

    return this.withHostExecSlot(entry, async () => {
      const usedClient = await this.ensureEntryClient(entry, record);
      try {
        return await execSshCommand(usedClient, command);
      } catch {
        // 仅当出错的 client 仍是当前活跃连接时清理重连，避免误杀其他并发请求刚建好的新连接
        if (entry.client === usedClient) {
          this.closeEntryClient(entry);
        }
        const retryClient = await this.ensureEntryClient(entry, record);
        return execSshCommand(retryClient, command);
      }
    });
  }

  /**
   * 通过指定主机的保活 SSH 连接打开一条指向远端目标地址的 TCP 转发通道（`forwardOut`）。
   * 供通用服务预览代理直接访问远端主机 `127.0.0.1:<port>` 或内网服务，无需暴露公网端口。
   */
  async openTcpStreamOnHost(
    hostId: string,
    dstHost: string,
    dstPort: number,
  ): Promise<ClientChannel> {
    const record = getSshHostRecord(hostId);
    if (!record) {
      throw new Error("未找到指定的主机配置。");
    }

    const entry = this.getOrCreateEntry(record);
    const ensureConnected = async (): Promise<Client> => {
      if (entry.client) return entry.client;
      const established = await connectSshHost(record, {
        allowUntrustedForProbe: false,
        timeoutMs: 10_000,
      });
      entry.client = established.client;
      entry.status = "online";
      this.attachClientLifecycle(entry, established.client);
      return established.client;
    };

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

    const client = await ensureConnected();
    try {
      return await forwardOnce(client);
    } catch {
      this.closeEntryClient(entry);
      const freshClient = await ensureConnected();
      return forwardOnce(freshClient);
    }
  }

  /**
   * 以流式方式在指定主机的保活 SSH 连接上执行单条远程命令，实时回调输出片段。
   */
  async runCommandStreamOnHost(
    hostId: string,
    command: string,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
  ): Promise<{ code: number | null }> {
    const record = getSshHostRecord(hostId);
    if (!record) {
      throw new Error("未找到指定的主机配置。");
    }

    const entry = this.getOrCreateEntry(record);
    if (!entry.client) {
      const established = await connectSshHost(record, {
        allowUntrustedForProbe: false,
        timeoutMs: 10_000,
      });
      entry.client = established.client;
      entry.status = "online";
      this.attachClientLifecycle(entry, established.client);
    }

    const execOnce = (client: Client) =>
      new Promise<{ code: number | null }>((resolve, reject) => {
        client.exec(command, (err, stream) => {
          if (err) {
            reject(err);
            return;
          }

          const onAbort = () => {
            try {
              stream.close();
            } catch {
              // ignore
            }
          };
          signal?.addEventListener("abort", onAbort, { once: true });

          stream.on("data", (data: Buffer) => {
            onChunk(data.toString("utf8"));
          });
          stream.stderr.on("data", (data: Buffer) => {
            onChunk(data.toString("utf8"));
          });
          stream.on("close", (code: number | null) => {
            signal?.removeEventListener("abort", onAbort);
            resolve({ code });
          });
        });
      });

    try {
      return await execOnce(entry.client);
    } catch {
      this.closeEntryClient(entry);
      const established = await connectSshHost(record, {
        allowUntrustedForProbe: false,
        timeoutMs: 10_000,
      });
      entry.client = established.client;
      entry.status = "online";
      this.attachClientLifecycle(entry, established.client);
      return execOnce(entry.client);
    }
  }

  /**
   * 并发刷新全部已配置主机，返回最新状态映射表。
   */
  async refreshAllHosts(forceReconnect = false): Promise<Record<string, SshHostRuntimeStatus>> {
    this.started = true;
    const records = listSshHostRecords();
    const activeIds = new Set(records.map((r) => r.id));

    for (const [id, entry] of Array.from(this.entries.entries())) {
      if (!activeIds.has(id)) {
        this.closeEntryClient(entry);
        this.entries.delete(id);
      }
    }

    const settled = await Promise.all(
      records.map(async (record) => {
        const status = await this.refreshHost(record.id, forceReconnect);
        return [record.id, status] as const;
      }),
    );

    const result: Record<string, SshHostRuntimeStatus> = {};
    for (const [id, status] of settled) {
      if (status) {
        result[id] = status;
      }
    }
    return result;
  }

  /**
   * 主机配置变更（如修改 IP/端口/密码/指纹）时断开旧连接并立即后台重连一次。
   */
  handleHostConfigChanged(hostId: string): void {
    const entry = this.entries.get(hostId);
    if (entry) {
      this.closeEntryClient(entry);
    }
    void this.refreshHost(hostId, true);
  }

  /**
   * 主机删除时立即释放其后台长连接。
   */
  handleHostDeleted(hostId: string): void {
    const entry = this.entries.get(hostId);
    if (entry) {
      this.closeEntryClient(entry);
      this.entries.delete(hostId);
    }
  }
}

declare global {
  var __hncSshHostMonitor: SshHostMonitor | undefined;
}

function getOrCreateMonitor(): SshHostMonitor {
  const existing = globalThis.__hncSshHostMonitor;
  if (
    existing &&
    existing.version === MONITOR_VERSION &&
    typeof existing.runCommandOnHost === "function" &&
    typeof existing.runCommandStreamOnHost === "function" &&
    typeof existing.openTcpStreamOnHost === "function"
  ) {
    return existing;
  }
  if (existing && typeof existing.dispose === "function") {
    existing.dispose();
  }
  const fresh = new SshHostMonitor();
  globalThis.__hncSshHostMonitor = fresh;
  return fresh;
}

export const sshHostMonitor: SshHostMonitor = getOrCreateMonitor();
