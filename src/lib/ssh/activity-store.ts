import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import type {
  SshActivityCategory,
  SshActivityDetail,
  SshActivityStatus,
  SshActivitySummary,
} from "./types";

const MAX_TRANSCRIPT_BYTES = 512 * 1024;
const RETENTION_DAYS = 30;
const MAX_HISTORY_PER_HOST = 500;
const FLUSH_DEBOUNCE_MS = 800;

export type SshActivityStreamEvent =
  | { type: "chunk"; data: string }
  | {
      type: "done";
      status: SshActivityStatus;
      exitCode?: number | null;
      error?: string;
      endedAt: string;
      durationMs: number;
    };

type ActivityListener = (event: SshActivityStreamEvent) => void;

type ActiveMemoryEntry = {
  summary: SshActivitySummary;
  transcript: string;
  listeners: Set<ActivityListener>;
  dirty: boolean;
  flushTimer: ReturnType<typeof setTimeout> | null;
};

type ActivityRow = {
  id: string;
  host_id: string;
  host_name: string;
  category: string;
  reason: string;
  command_preview: string | null;
  as_root: number;
  proxy_url: string | null;
  status: string;
  exit_code: number | null;
  error: string | null;
  transcript: string;
  transcript_bytes: number;
  started_at: string;
  last_activity_at: string;
  ended_at: string | null;
  duration_ms: number | null;
};

function getDataDir(): string {
  const custom = process.env.DATA_DIR?.trim();
  return custom ? resolve(custom) : resolve(process.cwd(), "data");
}

function getDbFilePath(): string {
  const dir = getDataDir();
  mkdirSync(dir, { recursive: true });
  return join(dir, "ssh-activity.db");
}

function initSchema(db: DatabaseSync): void {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;

    CREATE TABLE IF NOT EXISTS ssh_activities (
      id TEXT PRIMARY KEY,
      host_id TEXT NOT NULL,
      host_name TEXT NOT NULL,
      category TEXT NOT NULL,
      reason TEXT NOT NULL,
      command_preview TEXT,
      as_root INTEGER NOT NULL DEFAULT 0,
      proxy_url TEXT,
      status TEXT NOT NULL,
      exit_code INTEGER,
      error TEXT,
      transcript TEXT NOT NULL DEFAULT '',
      transcript_bytes INTEGER NOT NULL DEFAULT 0,
      started_at TEXT NOT NULL,
      last_activity_at TEXT NOT NULL,
      ended_at TEXT,
      duration_ms INTEGER
    );

    CREATE INDEX IF NOT EXISTS idx_ssh_act_host_started
      ON ssh_activities(host_id, started_at DESC);
    CREATE INDEX IF NOT EXISTS idx_ssh_act_host_status
      ON ssh_activities(host_id, status, last_activity_at DESC);
    CREATE INDEX IF NOT EXISTS idx_ssh_act_host_cat
      ON ssh_activities(host_id, category, started_at DESC);
  `);
}

function trimTranscriptRolling(raw: string): string {
  const byteLen = Buffer.byteLength(raw, "utf8");
  if (byteLen <= MAX_TRANSCRIPT_BYTES) {
    return raw;
  }
  const notice = "...[历史往来内容超过 512KB，已自动滚动裁剪较早部分]...\n";
  // 粗略按字符尾部保留，确保字节数严格在上限内
  let sliced = raw.slice(-Math.floor(MAX_TRANSCRIPT_BYTES * 0.78));
  const firstNewline = sliced.indexOf("\n");
  if (firstNewline > 0 && firstNewline < 512) {
    sliced = sliced.slice(firstNewline + 1);
  }
  return `${notice}${sliced}`;
}

function rowToSummary(row: Omit<ActivityRow, "transcript">): SshActivitySummary {
  return {
    id: row.id,
    hostId: row.host_id,
    hostName: row.host_name,
    category: row.category as SshActivityCategory,
    reason: row.reason,
    commandPreview: row.command_preview ?? undefined,
    asRoot: row.as_root === 1,
    proxyUrl: row.proxy_url ?? undefined,
    status: row.status as SshActivityStatus,
    exitCode: row.exit_code,
    error: row.error ?? undefined,
    transcriptBytes: row.transcript_bytes,
    startedAt: row.started_at,
    lastActivityAt: row.last_activity_at,
    endedAt: row.ended_at ?? undefined,
    durationMs: row.duration_ms ?? undefined,
  };
}

function rowToDetail(row: ActivityRow): SshActivityDetail {
  return {
    ...rowToSummary(row),
    transcript: row.transcript,
  };
}

export type OpenSshActivityInput = {
  hostId: string;
  hostName: string;
  category: SshActivityCategory;
  reason: string;
  commandPreview?: string;
  asRoot?: boolean;
  proxyUrl?: string;
  initialTranscript?: string;
};

export type QuerySshActivitiesOptions = {
  category?: SshActivityCategory | "all";
  status?: SshActivityStatus | "all";
  search?: string;
  limit?: number;
  offset?: number;
};

export type QuerySshActivitiesResult = {
  items: SshActivitySummary[];
  total: number;
  activeCount: number;
};

type SharedStoreState = {
  db: DatabaseSync | null;
  dbPath: string | null;
  activeEntries: Map<string, ActiveMemoryEntry>;
};

const globalForActivity = globalThis as unknown as {
  __hncSshActivityState?: SharedStoreState;
};

function getSharedState(): SharedStoreState {
  if (!globalForActivity.__hncSshActivityState) {
    globalForActivity.__hncSshActivityState = {
      db: null,
      dbPath: null,
      activeEntries: new Map(),
    };
  }
  return globalForActivity.__hncSshActivityState;
}

export class SshActivityStore {
  private readonly shared: SharedStoreState;

  constructor(shared?: SharedStoreState) {
    this.shared = shared ?? getSharedState();
  }

  private getDb(): DatabaseSync {
    const targetPath = getDbFilePath();
    if (this.shared.db && this.shared.dbPath === targetPath) {
      return this.shared.db;
    }
    if (this.shared.db) {
      try {
        this.shared.db.close();
      } catch {
        // ignore
      }
    }
    const db = new DatabaseSync(targetPath);
    initSchema(db);
    // 服务重启自愈：把磁盘中遗留的 active 会话标记为 closed，避免僵尸状态
    const nowIso = new Date().toISOString();
    db.prepare(
      `UPDATE ssh_activities
       SET status = 'closed',
           ended_at = COALESCE(ended_at, ?),
           error = COALESCE(error, '服务重启导致会话结束')
       WHERE status = 'active'`,
    ).run(nowIso);

    this.shared.db = db;
    this.shared.dbPath = targetPath;
    return db;
  }

  private flushEntryToDb(entry: ActiveMemoryEntry): void {
    if (entry.flushTimer) {
      clearTimeout(entry.flushTimer);
      entry.flushTimer = null;
    }
    if (!entry.dirty) {
      return;
    }
    entry.dirty = false;
    try {
      const db = this.getDb();
      db.prepare(
        `UPDATE ssh_activities
         SET transcript = ?, transcript_bytes = ?, last_activity_at = ?
         WHERE id = ?`,
      ).run(
        entry.transcript,
        entry.summary.transcriptBytes,
        entry.summary.lastActivityAt,
        entry.summary.id,
      );
    } catch {
      // ignore transient write errors
    }
  }

  private scheduleFlush(entry: ActiveMemoryEntry): void {
    entry.dirty = true;
    if (entry.flushTimer) {
      return;
    }
    entry.flushTimer = setTimeout(() => {
      entry.flushTimer = null;
      this.flushEntryToDb(entry);
    }, FLUSH_DEBOUNCE_MS);
    entry.flushTimer.unref?.();
  }

  private pruneHostHistory(hostId: string): void {
    try {
      const db = this.getDb();
      const cutoffIso = new Date(Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
      db.prepare(
        `DELETE FROM ssh_activities
         WHERE host_id = ? AND status != 'active' AND started_at < ?`,
      ).run(hostId, cutoffIso);

      db.prepare(
        `DELETE FROM ssh_activities
         WHERE id IN (
           SELECT id FROM ssh_activities
           WHERE host_id = ? AND status != 'active'
           ORDER BY started_at DESC
           LIMIT -1 OFFSET ?
         )`,
      ).run(hostId, MAX_HISTORY_PER_HOST);
    } catch {
      // ignore prune error
    }
  }

  openActivity(input: OpenSshActivityInput): SshActivitySummary {
    const id = randomUUID();
    const nowIso = new Date().toISOString();
    const initial = input.initialTranscript ? trimTranscriptRolling(input.initialTranscript) : "";
    const transcriptBytes = Buffer.byteLength(initial, "utf8");
    const commandPreview = input.commandPreview?.trim().slice(0, 300) || undefined;

    const summary: SshActivitySummary = {
      id,
      hostId: input.hostId,
      hostName: input.hostName,
      category: input.category,
      reason: input.reason,
      commandPreview,
      asRoot: Boolean(input.asRoot),
      proxyUrl: input.proxyUrl,
      status: "active",
      transcriptBytes,
      startedAt: nowIso,
      lastActivityAt: nowIso,
    };

    const db = this.getDb();
    db.prepare(
      `INSERT INTO ssh_activities (
         id, host_id, host_name, category, reason, command_preview,
         as_root, proxy_url, status, transcript, transcript_bytes,
         started_at, last_activity_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`,
    ).run(
      id,
      summary.hostId,
      summary.hostName,
      summary.category,
      summary.reason,
      summary.commandPreview ?? null,
      summary.asRoot ? 1 : 0,
      summary.proxyUrl ?? null,
      initial,
      transcriptBytes,
      nowIso,
      nowIso,
    );

    const entry: ActiveMemoryEntry = {
      summary,
      transcript: initial,
      listeners: new Set(),
      dirty: false,
      flushTimer: null,
    };
    this.shared.activeEntries.set(id, entry);
    return { ...summary };
  }

  appendTranscript(activityId: string, chunk: string): void {
    if (!chunk) return;
    const entry = this.shared.activeEntries.get(activityId);
    if (!entry) {
      return;
    }
    const nowIso = new Date().toISOString();
    entry.transcript = trimTranscriptRolling(entry.transcript + chunk);
    entry.summary.transcriptBytes = Buffer.byteLength(entry.transcript, "utf8");
    entry.summary.lastActivityAt = nowIso;

    for (const listener of entry.listeners) {
      try {
        listener({ type: "chunk", data: chunk });
      } catch {
        // ignore listener failure
      }
    }

    this.scheduleFlush(entry);
  }

  closeActivity(
    activityId: string,
    result: {
      status: Exclude<SshActivityStatus, "active">;
      exitCode?: number | null;
      error?: string;
    },
  ): void {
    const entry = this.shared.activeEntries.get(activityId);
    const nowIso = new Date().toISOString();

    if (entry) {
      if (entry.flushTimer) {
        clearTimeout(entry.flushTimer);
        entry.flushTimer = null;
      }
      const startedMs = Date.parse(entry.summary.startedAt);
      const durationMs = Number.isFinite(startedMs) ? Math.max(0, Date.now() - startedMs) : 0;

      entry.summary.status = result.status;
      entry.summary.exitCode = result.exitCode ?? null;
      entry.summary.error = result.error;
      entry.summary.endedAt = nowIso;
      entry.summary.lastActivityAt = nowIso;
      entry.summary.durationMs = durationMs;

      try {
        const db = this.getDb();
        db.prepare(
          `UPDATE ssh_activities
           SET status = ?, exit_code = ?, error = ?,
               transcript = ?, transcript_bytes = ?,
               last_activity_at = ?, ended_at = ?, duration_ms = ?
           WHERE id = ?`,
        ).run(
          result.status,
          result.exitCode ?? null,
          result.error ?? null,
          entry.transcript,
          entry.summary.transcriptBytes,
          nowIso,
          nowIso,
          durationMs,
          activityId,
        );
      } catch {
        // ignore
      }

      for (const listener of entry.listeners) {
        try {
          listener({
            type: "done",
            status: result.status,
            exitCode: result.exitCode ?? null,
            error: result.error,
            endedAt: nowIso,
            durationMs,
          });
        } catch {
          // ignore
        }
      }
      entry.listeners.clear();
      this.shared.activeEntries.delete(activityId);
      this.pruneHostHistory(entry.summary.hostId);
      return;
    }

    // 兜底更新（非内存活跃记录）
    try {
      const db = this.getDb();
      db.prepare(
        `UPDATE ssh_activities
         SET status = ?, exit_code = ?, error = ?, ended_at = ?, last_activity_at = ?
         WHERE id = ?`,
      ).run(
        result.status,
        result.exitCode ?? null,
        result.error ?? null,
        nowIso,
        nowIso,
        activityId,
      );
    } catch {
      // ignore
    }
  }

  getActivity(activityId: string): SshActivityDetail | null {
    const active = this.shared.activeEntries.get(activityId);
    if (active) {
      return {
        ...active.summary,
        transcript: active.transcript,
      };
    }

    const db = this.getDb();
    const row = db.prepare("SELECT * FROM ssh_activities WHERE id = ?").get(activityId) as
      | ActivityRow
      | undefined;
    return row ? rowToDetail(row) : null;
  }

  subscribe(
    activityId: string,
    listener: ActivityListener,
  ): {
    detail: SshActivityDetail;
    unsubscribe: () => void;
  } | null {
    const active = this.shared.activeEntries.get(activityId);
    if (active) {
      active.listeners.add(listener);
      return {
        detail: {
          ...active.summary,
          transcript: active.transcript,
        },
        unsubscribe: () => {
          active.listeners.delete(listener);
        },
      };
    }

    const archived = this.getActivity(activityId);
    if (!archived) {
      return null;
    }
    return {
      detail: archived,
      unsubscribe: () => {},
    };
  }

  listHostActivities(
    hostId: string,
    options?: QuerySshActivitiesOptions,
  ): QuerySshActivitiesResult {
    // 先把内存活跃记录的最新元数据同步，保证排序和字节数实时准确
    for (const entry of this.shared.activeEntries.values()) {
      if (entry.summary.hostId === hostId && entry.dirty) {
        this.flushEntryToDb(entry);
      }
    }

    const db = this.getDb();
    const where: string[] = ["host_id = ?"];
    const params: SQLInputValue[] = [hostId];

    if (options?.category && options.category !== "all") {
      where.push("category = ?");
      params.push(options.category);
    }
    if (options?.status && options.status !== "all") {
      where.push("status = ?");
      params.push(options.status);
    }
    if (options?.search && options.search.trim().length > 0) {
      const pattern = `%${options.search.trim()}%`;
      where.push("(reason LIKE ? OR command_preview LIKE ? OR error LIKE ?)");
      params.push(pattern, pattern, pattern);
    }

    const whereSql = where.join(" AND ");
    const limit = Math.max(1, Math.min(200, Math.floor(options?.limit ?? 50)));
    const offset = Math.max(0, Math.floor(options?.offset ?? 0));

    const totalRow = db
      .prepare(`SELECT COUNT(*) AS cnt FROM ssh_activities WHERE ${whereSql}`)
      .get(...params) as { cnt: number };

    const activeRow = db
      .prepare(`SELECT COUNT(*) AS cnt FROM ssh_activities WHERE host_id = ? AND status = 'active'`)
      .get(hostId) as { cnt: number };

    // 活跃会话始终置顶，其次按最近活动/启动时间倒序
    const rows = db
      .prepare(
        `SELECT id, host_id, host_name, category, reason, command_preview,
                as_root, proxy_url, status, exit_code, error,
                transcript_bytes, started_at, last_activity_at, ended_at, duration_ms
         FROM ssh_activities
         WHERE ${whereSql}
         ORDER BY CASE WHEN status = 'active' THEN 0 ELSE 1 END ASC,
                  last_activity_at DESC,
                  started_at DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset) as Omit<ActivityRow, "transcript">[];

    return {
      items: rows.map((row) => {
        const mem = this.shared.activeEntries.get(row.id);
        return mem ? { ...mem.summary } : rowToSummary(row);
      }),
      total: Number(totalRow?.cnt ?? 0),
      activeCount: Number(activeRow?.cnt ?? 0),
    };
  }

  clearHostHistory(hostId: string): number {
    const db = this.getDb();
    const res = db
      .prepare("DELETE FROM ssh_activities WHERE host_id = ? AND status != 'active'")
      .run(hostId);
    return Number(res.changes ?? 0);
  }

  closeAllForHost(hostId: string, reason = "主机已删除，会话关闭"): void {
    for (const [id, entry] of Array.from(this.shared.activeEntries.entries())) {
      if (entry.summary.hostId === hostId) {
        this.closeActivity(id, { status: "closed", error: reason });
      }
    }
  }

  close(): void {
    for (const entry of this.shared.activeEntries.values()) {
      this.flushEntryToDb(entry);
    }
    if (this.shared.db) {
      try {
        this.shared.db.close();
      } catch {
        // ignore
      }
      this.shared.db = null;
      this.shared.dbPath = null;
    }
  }
}

export const sshActivityStore = new SshActivityStore();
