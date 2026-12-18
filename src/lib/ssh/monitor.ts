import type { ClientChannel } from "ssh2";

import { sshActivityStore } from "./activity-store";
import { sshConnectionPool } from "./connection-pool";
import { sshExecutor } from "./executor";
import { getSshHostRecord, listSshHostRecords, saveSshHostTelemetry } from "./store";
import type {
  SshExecutionMeta,
  SshHostRecord,
  SshHostRuntimeStatus,
  SshHostTelemetry,
} from "./types";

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
  status: SshHostRuntimeStatus["status"];
  lastCheckedAt?: string;
  error?: string;
  telemetry?: SshHostTelemetry;
  inflight: Promise<SshHostRuntimeStatus> | null;
  unsubDisconnect?: () => void;
};

type SharedMonitorState = {
  entries: Map<string, MonitorEntry>;
  started: boolean;
  pollTimer: ReturnType<typeof setInterval> | null;
};

const POLL_INTERVAL_MS = 60_000;

const globalForMonitor = globalThis as unknown as {
  __hncSshMonitorState?: SharedMonitorState;
};

function getSharedMonitorState(): SharedMonitorState {
  if (!globalForMonitor.__hncSshMonitorState) {
    globalForMonitor.__hncSshMonitorState = {
      entries: new Map(),
      started: false,
      pollTimer: null,
    };
  }
  return globalForMonitor.__hncSshMonitorState;
}

/**
 * 后台保活探活与主机遥测采集器（底层连接池与命令执行统一委托至 SshConnectionPool / SshExecutor）。
 */
export class SshHostMonitor {
  private readonly shared: SharedMonitorState;

  constructor(shared?: SharedMonitorState) {
    this.shared = shared ?? getSharedMonitorState();
    if (!this.shared.pollTimer) {
      this.shared.pollTimer = setInterval(() => {
        void this.refreshAllHosts();
      }, POLL_INTERVAL_MS);
      this.shared.pollTimer.unref?.();
    }
  }

  dispose(): void {
    if (this.shared.pollTimer) {
      clearInterval(this.shared.pollTimer);
      this.shared.pollTimer = null;
    }
    for (const entry of this.shared.entries.values()) {
      entry.unsubDisconnect?.();
    }
    this.shared.entries.clear();
    sshConnectionPool.dispose();
  }

  ensureStarted(): void {
    if (this.shared.started) return;
    this.shared.started = true;
    void this.refreshAllHosts();
  }

  private getOrCreateEntry(record: SshHostRecord): MonitorEntry {
    let entry = this.shared.entries.get(record.id);
    if (!entry) {
      entry = {
        hostId: record.id,
        status: sshConnectionPool.hasActiveClient(record.id) ? "online" : "offline",
        telemetry: record.lastTelemetry,
        inflight: null,
      };
      entry.unsubDisconnect = sshConnectionPool.onHostDisconnect(record.id, (reason) => {
        entry!.status = "offline";
        entry!.error = reason;
      });
      this.shared.entries.set(record.id, entry);
    } else if (!entry.telemetry && record.lastTelemetry) {
      entry.telemetry = record.lastTelemetry;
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

  getStatusesSnapshot(): Record<string, SshHostRuntimeStatus> {
    this.ensureStarted();
    const records = listSshHostRecords();
    const activeIds = new Set(records.map((r) => r.id));

    for (const [id, entry] of Array.from(this.shared.entries.entries())) {
      if (!activeIds.has(id)) {
        entry.unsubDisconnect?.();
        sshConnectionPool.removeHost(id);
        this.shared.entries.delete(id);
      }
    }

    const result: Record<string, SshHostRuntimeStatus> = {};
    for (const record of records) {
      const entry = this.getOrCreateEntry(record);
      result[record.id] = this.toRuntimeStatus(entry);
    }
    return result;
  }

  async refreshHost(hostId: string, forceReconnect = false): Promise<SshHostRuntimeStatus | null> {
    const record = getSshHostRecord(hostId);
    if (!record) {
      const existing = this.shared.entries.get(hostId);
      if (existing) {
        existing.unsubDisconnect?.();
        this.shared.entries.delete(hostId);
      }
      sshConnectionPool.removeHost(hostId);
      return null;
    }

    const entry = this.getOrCreateEntry(record);
    if (entry.inflight) {
      return entry.inflight;
    }

    const task = (async (): Promise<SshHostRuntimeStatus> => {
      if (forceReconnect) {
        sshConnectionPool.invalidateHost(hostId, "手动刷新，重建保活长连接");
      }

      if (!sshConnectionPool.hasActiveClient(hostId)) {
        entry.status = "connecting";
      }

      const checkedAt = new Date().toISOString();
      entry.lastCheckedAt = checkedAt;

      try {
        await sshConnectionPool.ensureClient(record, 8_000);
        const keepaliveActivityId = sshConnectionPool.getKeepaliveActivityId(hostId) ?? undefined;

        const execResult = await sshExecutor.exec(record.id, TELEMETRY_PROBE_SCRIPT, {
          meta: {
            category: "host",
            kind: "session",
            reason: forceReconnect ? "手动刷新状态探活" : "定时保活探活",
            metadata: { action: "保活探活" },
            appendToActivityId: keepaliveActivityId,
          },
        });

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
        if (hasAnyMetric) {
          entry.telemetry = telemetry;
          saveSshHostTelemetry(record.id, telemetry);
        }
        entry.lastCheckedAt = collectedAt;
      } catch (err) {
        sshConnectionPool.invalidateHost(
          hostId,
          err instanceof Error ? err.message : "主机探活失败",
        );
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

  /**
   * 兼容薄转发：委托至统一执行引擎 sshExecutor（自动注入主机代理 Hook 与会话日志）。
   */
  runCommandOnHost(
    hostId: string,
    command: string,
    meta?: SshExecutionMeta,
  ): Promise<{ stdout: string; stderr: string; code: number | null }> {
    return sshExecutor.exec(hostId, command, { meta });
  }

  /**
   * 兼容薄转发：委托至统一执行引擎 sshExecutor.openTcpStream。
   */
  openTcpStreamOnHost(
    hostId: string,
    dstHost: string,
    dstPort: number,
    meta?: SshExecutionMeta,
  ): Promise<ClientChannel> {
    return sshExecutor.openTcpStream(hostId, dstHost, dstPort, { meta });
  }

  /**
   * 兼容薄转发：委托至统一执行引擎 sshExecutor.execStream。
   */
  runCommandStreamOnHost(
    hostId: string,
    command: string,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
    meta?: SshExecutionMeta,
  ): Promise<{ code: number | null }> {
    return sshExecutor.execStream(hostId, command, onChunk, { signal, meta });
  }

  async refreshAllHosts(forceReconnect = false): Promise<Record<string, SshHostRuntimeStatus>> {
    this.shared.started = true;
    const records = listSshHostRecords();
    const activeIds = new Set(records.map((r) => r.id));

    for (const [id, entry] of Array.from(this.shared.entries.entries())) {
      if (!activeIds.has(id)) {
        entry.unsubDisconnect?.();
        sshConnectionPool.removeHost(id);
        this.shared.entries.delete(id);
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

  handleHostConfigChanged(hostId: string): void {
    sshConnectionPool.invalidateHost(hostId, "主机配置已更新，重建长连接");
    void this.refreshHost(hostId, true);
  }

  handleHostDeleted(hostId: string): void {
    const entry = this.shared.entries.get(hostId);
    if (entry) {
      entry.unsubDisconnect?.();
      this.shared.entries.delete(hostId);
    }
    sshConnectionPool.removeHost(hostId);
    sshActivityStore.closeAllForHost(hostId, "主机已删除，会话关闭");
  }

  /**
   * 备份恢复前重置所有主机监控状态并断开长连接池（保留轮询定时器供恢复后重新探活）。
   */
  resetForRestore(): void {
    for (const entry of this.shared.entries.values()) {
      entry.unsubDisconnect?.();
    }
    this.shared.entries.clear();
    sshConnectionPool.dispose();
  }
}

export const sshHostMonitor: SshHostMonitor = new SshHostMonitor();
