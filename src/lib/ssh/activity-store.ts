import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { runSqliteMigrations, type SqliteMigrationStep } from "../sqlite-migrator";

import type {
  SshActivityCategory,
  SshActivityDetail,
  SshActivityKind,
  SshActivityMetadata,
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
  cancelHandler?: () => void | Promise<void>;
};

type ActivityRow = {
  id: string;
  host_id: string;
  host_name: string;
  category: string;
  kind?: string | null;
  reason: string;
  command_preview: string | null;
  as_root: number;
  proxy_url: string | null;
  metadata_json?: string | null;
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

export type SshActivityBackupRow = {
  id: string;
  host_id: string;
  host_name: string;
  category: string;
  kind: string;
  reason: string;
  command_preview: string | null;
  as_root: number;
  proxy_url: string | null;
  metadata_json: string | null;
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

const SSH_ACTIVITY_MIGRATIONS: readonly SqliteMigrationStep[] = [
  {
    version: 1,
    description: "Initialize ssh_activities table, indexes, and legacy category normalization",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS ssh_activities (
          id TEXT PRIMARY KEY,
          host_id TEXT NOT NULL,
          host_name TEXT NOT NULL,
          category TEXT NOT NULL,
          kind TEXT NOT NULL DEFAULT 'task',
          reason TEXT NOT NULL,
          command_preview TEXT,
          as_root INTEGER NOT NULL DEFAULT 0,
          proxy_url TEXT,
          metadata_json TEXT,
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

      // 兼容旧版数据库结构：按需补充 kind 与 metadata_json 列，并将旧细粒度分类迁移至模块分类
      const cols = db.prepare("PRAGMA table_info(ssh_activities)").all() as Array<{ name: string }>;
      const colNames = new Set(cols.map((c) => c.name));
      if (!colNames.has("kind")) {
        db.exec("ALTER TABLE ssh_activities ADD COLUMN kind TEXT NOT NULL DEFAULT 'task'");
      }
      if (!colNames.has("metadata_json")) {
        db.exec("ALTER TABLE ssh_activities ADD COLUMN metadata_json TEXT");
      }

      // 一次性平滑迁移旧分类名称到按模块划分的新分类
      db.exec(`
        UPDATE ssh_activities SET category = 'host', kind = 'session', metadata_json = COALESCE(metadata_json, '{"action":"保活长连接"}') WHERE category = 'host_keepalive';
        UPDATE ssh_activities SET category = 'host', kind = 'task', metadata_json = COALESCE(metadata_json, '{"action":"连接测试"}') WHERE category = 'connection_test';
        UPDATE ssh_activities SET category = 'host', kind = 'task', metadata_json = COALESCE(metadata_json, '{"action":"登录日志审计"}') WHERE category = 'log_audit';
        UPDATE ssh_activities SET category = 'terminal', kind = 'session', metadata_json = COALESCE(metadata_json, '{"action":"手动终端","terminalMode":"manual"}') WHERE category = 'terminal_manual';
        UPDATE ssh_activities SET category = 'terminal', kind = 'session', metadata_json = COALESCE(metadata_json, '{"action":"AI 终端","terminalMode":"ai"}') WHERE category = 'terminal_ai';
        UPDATE ssh_activities SET category = 'software', kind = 'task', metadata_json = COALESCE(metadata_json, '{"action":"软件探测"}') WHERE category = 'software_probe';
        UPDATE ssh_activities SET category = 'software', kind = 'task', metadata_json = COALESCE(metadata_json, '{"action":"安装"}') WHERE category = 'software_install';
        UPDATE ssh_activities SET category = 'software', kind = 'task', metadata_json = COALESCE(metadata_json, '{"action":"升级"}') WHERE category = 'software_upgrade';
        UPDATE ssh_activities SET category = 'software', kind = 'task', metadata_json = COALESCE(metadata_json, '{"action":"卸载"}') WHERE category = 'software_uninstall';
        UPDATE ssh_activities SET category = 'software', kind = 'task', metadata_json = COALESCE(metadata_json, '{"action":"软件维护"}') WHERE category = 'software_action';
        UPDATE ssh_activities SET category = 'mesh', kind = 'task' WHERE category = 'mesh_ops';
        UPDATE ssh_activities SET category = 'proxy', kind = 'task' WHERE category = 'proxy_ops';
        UPDATE ssh_activities SET category = 'services', kind = 'task' WHERE category = 'service_ops';
        UPDATE ssh_activities SET category = 'tunnel', kind = 'session' WHERE category = 'tcp_tunnel';
        UPDATE ssh_activities SET category = 'files', kind = 'task' WHERE category = 'file_transfer';
      `);
    },
  },
];

function initSchema(db: DatabaseSync): void {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
  `);
  runSqliteMigrations(db, SSH_ACTIVITY_MIGRATIONS);
}

/**
 * 在暂存目录中从备份数据重建全新的 ssh-activity.db 文件，
 * 并将导出瞬间处于 active 状态的记录安全归档为 closed。
 */
export function writeSshActivityDatabaseForRestore(
  dbPath: string,
  rows: readonly SshActivityBackupRow[],
  exportedAtIso: string,
): void {
  const db = new DatabaseSync(dbPath);
  try {
    initSchema(db);
    if (rows.length > 0) {
      const stmt = db.prepare(`
        INSERT OR REPLACE INTO ssh_activities (
          id, host_id, host_name, category, kind, reason, command_preview,
          as_root, proxy_url, metadata_json, status, exit_code, error,
          transcript, transcript_bytes, started_at, last_activity_at, ended_at, duration_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      db.exec("BEGIN IMMEDIATE");
      try {
        for (const row of rows) {
          const isActive = row.status === "active";
          const normalizedStatus = isActive ? "closed" : row.status;
          const normalizedEndedAt = isActive
            ? (row.ended_at ?? exportedAtIso)
            : (row.ended_at ?? null);
          const normalizedError = isActive
            ? (row.error ?? "备份导出时处于活跃状态，恢复后自动归档")
            : (row.error ?? null);

          stmt.run(
            row.id,
            row.host_id,
            row.host_name,
            row.category,
            row.kind || "task",
            row.reason,
            row.command_preview ?? null,
            row.as_root ? 1 : 0,
            row.proxy_url ?? null,
            row.metadata_json ?? null,
            normalizedStatus,
            row.exit_code ?? null,
            normalizedError,
            row.transcript ?? "",
            Number(row.transcript_bytes ?? 0),
            row.started_at,
            row.last_activity_at || row.started_at,
            normalizedEndedAt,
            row.duration_ms ?? null,
          );
        }
        db.exec("COMMIT");
      } catch (err) {
        try {
          db.exec("ROLLBACK");
        } catch {
          // ignore
        }
        throw err;
      }
    }
    // 切换为 DELETE 日志模式后关闭，避免暂存目录遗留额外 -wal/-shm 文件
    db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    db.exec("PRAGMA journal_mode = DELETE;");
  } finally {
    db.close();
  }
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

function parseMetadataJson(raw?: string | null): SshActivityMetadata | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as SshActivityMetadata;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function rowToSummary(row: Omit<ActivityRow, "transcript">): SshActivitySummary {
  return {
    id: row.id,
    hostId: row.host_id,
    hostName: row.host_name,
    category: row.category as SshActivityCategory,
    kind: row.kind === "session" ? "session" : "task",
    reason: row.reason,
    commandPreview: row.command_preview ?? undefined,
    asRoot: row.as_root === 1,
    proxyUrl: row.proxy_url ?? undefined,
    metadata: parseMetadataJson(row.metadata_json),
    status: row.status as SshActivityStatus,
    cancellable: false,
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
  kind?: SshActivityKind;
  reason: string;
  commandPreview?: string;
  asRoot?: boolean;
  proxyUrl?: string;
  metadata?: SshActivityMetadata;
  initialTranscript?: string;
  onCancel?: () => void | Promise<void>;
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

    const kind: SshActivityKind = input.kind ?? "task";
    const metadataJson =
      input.metadata && Object.keys(input.metadata).length > 0
        ? JSON.stringify(input.metadata)
        : null;

    const summary: SshActivitySummary = {
      id,
      hostId: input.hostId,
      hostName: input.hostName,
      category: input.category,
      kind,
      reason: input.reason,
      commandPreview,
      asRoot: Boolean(input.asRoot),
      proxyUrl: input.proxyUrl,
      metadata: input.metadata,
      status: "active",
      cancellable: Boolean(input.onCancel),
      transcriptBytes,
      startedAt: nowIso,
      lastActivityAt: nowIso,
    };

    const db = this.getDb();
    db.prepare(
      `INSERT INTO ssh_activities (
         id, host_id, host_name, category, kind, reason, command_preview,
         as_root, proxy_url, metadata_json, status, transcript, transcript_bytes,
         started_at, last_activity_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`,
    ).run(
      id,
      summary.hostId,
      summary.hostName,
      summary.category,
      summary.kind,
      summary.reason,
      summary.commandPreview ?? null,
      summary.asRoot ? 1 : 0,
      summary.proxyUrl ?? null,
      metadataJson,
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
      cancelHandler: input.onCancel,
    };
    this.shared.activeEntries.set(id, entry);
    return { ...summary };
  }

  registerCancelHandler(
    activityId: string,
    handler: (() => void | Promise<void>) | undefined,
  ): void {
    const entry = this.shared.activeEntries.get(activityId);
    if (!entry) return;
    entry.cancelHandler = handler;
    entry.summary.cancellable = Boolean(handler);
  }

  async cancelActivity(
    activityId: string,
    reason = "由用户在会话日志页手动终止",
  ): Promise<{ ok: boolean; error?: string; detail?: SshActivityDetail }> {
    const entry = this.shared.activeEntries.get(activityId);
    if (!entry) {
      const existing = this.getActivity(activityId);
      if (!existing) {
        return { ok: false, error: "未找到指定的 SSH 会话记录。" };
      }
      return { ok: false, error: "该会话已结束，无需终止。", detail: existing };
    }

    const handler = entry.cancelHandler;
    entry.cancelHandler = undefined;
    entry.summary.cancellable = false;

    const ts = new Date().toLocaleTimeString("zh-CN", { hour12: false });
    this.appendTranscript(activityId, `\n[${ts}] [手动终止] ${reason}\n`);

    if (handler) {
      try {
        await handler();
      } catch {
        // 即使底层释放回调报错，也继续将活动记录标记为已终止
      }
    }

    // 若 cancelHandler 内部尚未关闭活动，则统一标记为 cancelled
    if (this.shared.activeEntries.has(activityId)) {
      this.closeActivity(activityId, {
        status: "cancelled",
        error: reason,
      });
    }

    return { ok: true, detail: this.getActivity(activityId) ?? undefined };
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
      entry.summary.cancellable = false;
      entry.cancelHandler = undefined;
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

    // 兜底更新（非内存活跃记录：若已被手动标记为 cancelled，则不覆盖其终止状态）
    try {
      const db = this.getDb();
      db.prepare(
        `UPDATE ssh_activities
         SET status = ?, exit_code = ?, error = ?, ended_at = ?, last_activity_at = ?
         WHERE id = ? AND status = 'active'`,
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
      where.push(
        "(reason LIKE ? OR command_preview LIKE ? OR error LIKE ? OR metadata_json LIKE ?)",
      );
      params.push(pattern, pattern, pattern, pattern);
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
        `SELECT id, host_id, host_name, category, kind, reason, command_preview,
                as_root, proxy_url, metadata_json, status, exit_code, error,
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

  /**
   * 导出全量 SSH 会话活动记录：先将内存中未刷盘的活跃会话缓冲同步到 SQLite，再无截断导出全表。
   */
  exportAllRowsForBackup(): SshActivityBackupRow[] {
    for (const entry of this.shared.activeEntries.values()) {
      this.flushEntryToDb(entry);
    }
    const db = this.getDb();
    const rows = db
      .prepare(
        `SELECT id, host_id, host_name, category, kind, reason, command_preview,
                as_root, proxy_url, metadata_json, status, exit_code, error,
                transcript, transcript_bytes, started_at, last_activity_at, ended_at, duration_ms
         FROM ssh_activities
         ORDER BY started_at ASC`,
      )
      .all() as ActivityRow[];

    return rows.map((row) => ({
      id: row.id,
      host_id: row.host_id,
      host_name: row.host_name,
      category: row.category,
      kind: row.kind ?? "task",
      reason: row.reason,
      command_preview: row.command_preview ?? null,
      as_root: Number(row.as_root ?? 0),
      proxy_url: row.proxy_url ?? null,
      metadata_json: row.metadata_json ?? null,
      status: row.status,
      exit_code: row.exit_code ?? null,
      error: row.error ?? null,
      transcript: row.transcript ?? "",
      transcript_bytes: Number(row.transcript_bytes ?? 0),
      started_at: row.started_at,
      last_activity_at: row.last_activity_at,
      ended_at: row.ended_at ?? null,
      duration_ms: row.duration_ms ?? null,
    }));
  }

  /**
   * 备份恢复前彻底释放所有内存活跃订阅者、防抖定时器与 SQLite 文件句柄（防止 Windows/Linux 文件锁冲突）。
   */
  prepareForRestore(): void {
    const nowIso = new Date().toISOString();
    for (const entry of this.shared.activeEntries.values()) {
      if (entry.flushTimer) {
        clearTimeout(entry.flushTimer);
        entry.flushTimer = null;
      }
      entry.dirty = false;
      for (const listener of entry.listeners) {
        try {
          listener({
            type: "done",
            status: "closed",
            exitCode: null,
            error: "系统正在恢复备份配置，会话已重置",
            endedAt: nowIso,
            durationMs: 0,
          });
        } catch {
          // ignore
        }
      }
      entry.listeners.clear();
    }
    this.shared.activeEntries.clear();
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
