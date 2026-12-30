import {
  getInterfaces,
  getSystemStatus,
  listOnlineClients,
  type IkuaiTarget,
} from "./ikuai-client";
import { getRouterRecord, listRouterRecords, saveRouterStatus } from "./store";
import type { RouterRecord, RouterStatus } from "./types";

const POLL_INTERVAL_MS = 60_000;

type MonitorEntry = {
  routerId: string;
  status: RouterStatus;
  inflight: Promise<RouterStatus> | null;
};

type SharedMonitorState = {
  entries: Map<string, MonitorEntry>;
  started: boolean;
  pollTimer: ReturnType<typeof setInterval> | null;
};

const globalForRouterMonitor = globalThis as unknown as {
  __hncRouterMonitorState?: SharedMonitorState;
};

function getSharedState(): SharedMonitorState {
  if (!globalForRouterMonitor.__hncRouterMonitorState) {
    globalForRouterMonitor.__hncRouterMonitorState = {
      entries: new Map(),
      started: false,
      pollTimer: null,
    };
  }
  return globalForRouterMonitor.__hncRouterMonitorState;
}

function targetOf(record: RouterRecord): IkuaiTarget {
  return {
    baseUrl: record.baseUrl,
    username: record.username,
    password: record.password,
  };
}

function baseStatus(routerId: string, record: RouterRecord): RouterStatus {
  return record.lastStatus ? { ...record.lastStatus, routerId } : { routerId, status: "offline" };
}

/** 采集单台路由器的状态：系统信息为主，在线终端数与首个 WAN 地址为辅（均容错）。 */
async function collectStatus(record: RouterRecord): Promise<RouterStatus> {
  const target = targetOf(record);
  const collectedAt = new Date().toISOString();
  const system = await getSystemStatus(target);

  const status: RouterStatus = {
    routerId: record.id,
    status: "online",
    lastCheckedAt: collectedAt,
    collectedAt,
    system,
  };

  if (system.wanIp) status.wanIp = system.wanIp;
  if (system.uptimeSeconds !== undefined) status.uptimeSeconds = system.uptimeSeconds;

  try {
    const clients = await listOnlineClients(target);
    status.onlineClientCount = clients.total ?? clients.items.length;
  } catch {
    // 在线终端为附加信息，失败不影响整体在线判定
  }

  try {
    const interfaces = await getInterfaces(target);
    if (!status.wanIp) {
      const wan = interfaces.items.find((item) => item.kind === "wan" && item.ip);
      if (wan?.ip) status.wanIp = wan.ip;
    }
    const up = interfaces.items.reduce((sum, item) => sum + (item.upBps ?? 0), 0);
    const down = interfaces.items.reduce((sum, item) => sum + (item.downBps ?? 0), 0);
    if (up > 0 || down > 0) status.traffic = { upBps: up, downBps: down };
  } catch {
    // 接口流量为附加信息
  }

  return status;
}

function isIkuaiError(err: unknown): { message: string; code?: number } {
  const anyErr = err as { message?: string; code?: number };
  return {
    message: anyErr?.message ?? "无法连接到路由器",
    code: typeof anyErr?.code === "number" ? anyErr.code : undefined,
  };
}

export class RouterMonitor {
  private readonly shared: SharedMonitorState;

  constructor(shared?: SharedMonitorState) {
    this.shared = shared ?? getSharedState();
    if (!this.shared.pollTimer) {
      this.shared.pollTimer = setInterval(() => {
        void this.refreshAllRouters();
      }, POLL_INTERVAL_MS);
      this.shared.pollTimer.unref?.();
    }
  }

  dispose(): void {
    if (this.shared.pollTimer) {
      clearInterval(this.shared.pollTimer);
      this.shared.pollTimer = null;
    }
    this.shared.entries.clear();
  }

  ensureStarted(): void {
    if (this.shared.started) return;
    this.shared.started = true;
    void this.refreshAllRouters();
  }

  private getOrCreateEntry(record: RouterRecord): MonitorEntry {
    let entry = this.shared.entries.get(record.id);
    if (!entry) {
      entry = { routerId: record.id, status: baseStatus(record.id, record), inflight: null };
      this.shared.entries.set(record.id, entry);
    }
    return entry;
  }

  getStatusesSnapshot(): Record<string, RouterStatus> {
    this.ensureStarted();
    const records = listRouterRecords();
    const activeIds = new Set(records.map((record) => record.id));
    for (const id of Array.from(this.shared.entries.keys())) {
      if (!activeIds.has(id)) this.shared.entries.delete(id);
    }
    const result: Record<string, RouterStatus> = {};
    for (const record of records) {
      result[record.id] = this.getOrCreateEntry(record).status;
    }
    return result;
  }

  async refreshRouter(routerId: string): Promise<RouterStatus | null> {
    const record = getRouterRecord(routerId);
    if (!record) {
      this.shared.entries.delete(routerId);
      return null;
    }
    const entry = this.getOrCreateEntry(record);
    if (entry.inflight) return entry.inflight;

    const task = (async (): Promise<RouterStatus> => {
      const checkingAt = new Date().toISOString();
      entry.status = { ...entry.status, status: "connecting", lastCheckedAt: checkingAt };
      try {
        const status = await collectStatus(record);
        entry.status = status;
        saveRouterStatus(record.id, status);
      } catch (err) {
        const info = isIkuaiError(err);
        const offline: RouterStatus = {
          routerId: record.id,
          status: "offline",
          lastCheckedAt: new Date().toISOString(),
          error: info.message,
          ...(info.code !== undefined ? { errorCode: String(info.code) } : {}),
          ...(entry.status.system ? { system: entry.status.system } : {}),
        };
        entry.status = offline;
        saveRouterStatus(record.id, offline);
      }
      return entry.status;
    })();

    entry.inflight = task;
    try {
      return await task;
    } finally {
      if (entry.inflight === task) entry.inflight = null;
    }
  }

  async refreshAllRouters(): Promise<Record<string, RouterStatus>> {
    this.shared.started = true;
    const records = listRouterRecords();
    const activeIds = new Set(records.map((record) => record.id));
    for (const id of Array.from(this.shared.entries.keys())) {
      if (!activeIds.has(id)) this.shared.entries.delete(id);
    }
    const settled = await Promise.all(
      records.map(async (record) => {
        const status = await this.refreshRouter(record.id);
        return [record.id, status] as const;
      }),
    );
    const result: Record<string, RouterStatus> = {};
    for (const [id, status] of settled) {
      if (status) result[id] = status;
    }
    return result;
  }

  handleRouterConfigChanged(routerId: string): void {
    this.shared.entries.delete(routerId);
    void this.refreshRouter(routerId);
  }

  handleRouterDeleted(routerId: string): void {
    this.shared.entries.delete(routerId);
  }

  resetForRestore(): void {
    this.shared.entries.clear();
  }
}

export const routerMonitor: RouterMonitor = new RouterMonitor();
