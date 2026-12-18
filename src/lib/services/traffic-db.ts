import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { runSqliteMigrations, type SqliteMigrationStep } from "../sqlite-migrator";

import type {
  HttpAccessLogEntry,
  StreamAccessLogEntry,
  TrafficStatsQuery,
  TrafficStatsResponse,
} from "./types";

function getDataDir(): string {
  const custom = process.env.DATA_DIR?.trim();
  return custom ? resolve(custom) : resolve(process.cwd(), "data");
}

function getDbFilePath(): string {
  const dir = getDataDir();
  mkdirSync(dir, { recursive: true });
  return join(dir, "traffic.db");
}

export type TrafficHttpBackupRow = {
  id: number;
  ts: number;
  host_id: string;
  host_name: string;
  service_id: string;
  service_name: string;
  domain: string;
  client_ip: string;
  method: string;
  uri: string;
  status: number;
  request_time_ms: number;
  upstream_time_ms: number;
  bytes_sent: number;
  request_length: number;
  user_agent: string;
  referer: string;
};

export type TrafficStreamBackupRow = {
  id: number;
  ts: number;
  host_id: string;
  host_name: string;
  service_id: string;
  service_name: string;
  client_ip: string;
  protocol: string;
  status: string;
  session_time_ms: number;
  bytes_sent: number;
  bytes_received: number;
  upstream_addr: string;
};

export type TrafficLogOffsetBackupRow = {
  host_id: string;
  log_kind: string;
  inode: string;
  byte_offset: number;
  updated_at: string;
};

export type TrafficBackupData = {
  httpAccessLogs: TrafficHttpBackupRow[];
  streamAccessLogs: TrafficStreamBackupRow[];
  logOffsets: TrafficLogOffsetBackupRow[];
};

const TRAFFIC_DB_MIGRATIONS: readonly SqliteMigrationStep[] = [
  {
    version: 1,
    description: "Initialize http_access_logs, stream_access_logs, and log_offsets tables",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS http_access_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ts INTEGER NOT NULL,
          host_id TEXT NOT NULL,
          host_name TEXT NOT NULL,
          service_id TEXT NOT NULL,
          service_name TEXT NOT NULL,
          domain TEXT NOT NULL,
          client_ip TEXT NOT NULL,
          method TEXT NOT NULL,
          uri TEXT NOT NULL,
          status INTEGER NOT NULL,
          request_time_ms REAL NOT NULL,
          upstream_time_ms REAL NOT NULL,
          bytes_sent INTEGER NOT NULL,
          request_length INTEGER NOT NULL,
          user_agent TEXT NOT NULL,
          referer TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_http_ts ON http_access_logs(ts);
        CREATE INDEX IF NOT EXISTS idx_http_service_ts ON http_access_logs(service_id, ts);
        CREATE INDEX IF NOT EXISTS idx_http_client_ts ON http_access_logs(client_ip, ts);

        CREATE TABLE IF NOT EXISTS stream_access_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ts INTEGER NOT NULL,
          host_id TEXT NOT NULL,
          host_name TEXT NOT NULL,
          service_id TEXT NOT NULL,
          service_name TEXT NOT NULL,
          client_ip TEXT NOT NULL,
          protocol TEXT NOT NULL,
          status TEXT NOT NULL,
          session_time_ms REAL NOT NULL,
          bytes_sent INTEGER NOT NULL,
          bytes_received INTEGER NOT NULL,
          upstream_addr TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_stream_ts ON stream_access_logs(ts);
        CREATE INDEX IF NOT EXISTS idx_stream_service_ts ON stream_access_logs(service_id, ts);

        CREATE TABLE IF NOT EXISTS log_offsets (
          host_id TEXT NOT NULL,
          log_kind TEXT NOT NULL,
          inode TEXT NOT NULL,
          byte_offset INTEGER NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (host_id, log_kind)
        );
      `);
    },
  },
];

function initSchema(db: DatabaseSync): void {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
  `);
  runSqliteMigrations(db, TRAFFIC_DB_MIGRATIONS);
}

let cachedDbPath = "";
let cachedDb: DatabaseSync | null = null;

function getDb(): DatabaseSync {
  const targetPath = getDbFilePath();
  if (cachedDb && cachedDbPath === targetPath) {
    return cachedDb;
  }
  if (cachedDb) {
    try {
      cachedDb.close();
    } catch {
      // ignore
    }
  }
  const db = new DatabaseSync(targetPath);
  initSchema(db);
  cachedDb = db;
  cachedDbPath = targetPath;
  return db;
}

export function closeTrafficDb(): void {
  if (cachedDb) {
    try {
      cachedDb.close();
    } catch {
      // ignore
    }
    cachedDb = null;
    cachedDbPath = "";
  }
}

/**
 * 全量导出 traffic.db 中的 HTTP 访问日志、Stream 转发日志与增量采集偏移量。
 */
export function exportAllTrafficRowsForBackup(): TrafficBackupData {
  const db = getDb();
  const httpRows = db.prepare("SELECT * FROM http_access_logs ORDER BY id ASC").all();
  const streamRows = db.prepare("SELECT * FROM stream_access_logs ORDER BY id ASC").all();
  const offsetRows = db
    .prepare("SELECT host_id, log_kind, inode, byte_offset, updated_at FROM log_offsets")
    .all();

  return {
    httpAccessLogs: httpRows.map((r) => ({
      id: Number(r.id),
      ts: Number(r.ts ?? 0),
      host_id: asText(r.host_id),
      host_name: asText(r.host_name),
      service_id: asText(r.service_id),
      service_name: asText(r.service_name),
      domain: asText(r.domain),
      client_ip: asText(r.client_ip),
      method: asText(r.method),
      uri: asText(r.uri),
      status: Number(r.status ?? 0),
      request_time_ms: Number(r.request_time_ms ?? 0),
      upstream_time_ms: Number(r.upstream_time_ms ?? 0),
      bytes_sent: Number(r.bytes_sent ?? 0),
      request_length: Number(r.request_length ?? 0),
      user_agent: asText(r.user_agent),
      referer: asText(r.referer),
    })),
    streamAccessLogs: streamRows.map((r) => ({
      id: Number(r.id),
      ts: Number(r.ts ?? 0),
      host_id: asText(r.host_id),
      host_name: asText(r.host_name),
      service_id: asText(r.service_id),
      service_name: asText(r.service_name),
      client_ip: asText(r.client_ip),
      protocol: asText(r.protocol),
      status: asText(r.status),
      session_time_ms: Number(r.session_time_ms ?? 0),
      bytes_sent: Number(r.bytes_sent ?? 0),
      bytes_received: Number(r.bytes_received ?? 0),
      upstream_addr: asText(r.upstream_addr),
    })),
    logOffsets: offsetRows.map((r) => ({
      host_id: asText(r.host_id),
      log_kind: asText(r.log_kind),
      inode: asText(r.inode),
      byte_offset: Number(r.byte_offset ?? 0),
      updated_at: asText(r.updated_at),
    })),
  };
}

/**
 * 在暂存目录中从备份数据重建全新的 traffic.db 文件（保留原记录 ID 与增量偏移量）。
 */
export function writeTrafficDatabaseForRestore(dbPath: string, data: TrafficBackupData): void {
  const db = new DatabaseSync(dbPath);
  try {
    initSchema(db);
    db.exec("BEGIN IMMEDIATE");
    try {
      if (data.httpAccessLogs.length > 0) {
        const httpStmt = db.prepare(`
          INSERT INTO http_access_logs (
            id, ts, host_id, host_name, service_id, service_name, domain, client_ip,
            method, uri, status, request_time_ms, upstream_time_ms, bytes_sent,
            request_length, user_agent, referer
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const e of data.httpAccessLogs) {
          httpStmt.run(
            e.id,
            e.ts,
            e.host_id,
            e.host_name,
            e.service_id,
            e.service_name,
            e.domain,
            e.client_ip,
            e.method,
            e.uri,
            e.status,
            e.request_time_ms,
            e.upstream_time_ms,
            e.bytes_sent,
            e.request_length,
            e.user_agent,
            e.referer,
          );
        }
      }

      if (data.streamAccessLogs.length > 0) {
        const streamStmt = db.prepare(`
          INSERT INTO stream_access_logs (
            id, ts, host_id, host_name, service_id, service_name, client_ip,
            protocol, status, session_time_ms, bytes_sent, bytes_received, upstream_addr
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const e of data.streamAccessLogs) {
          streamStmt.run(
            e.id,
            e.ts,
            e.host_id,
            e.host_name,
            e.service_id,
            e.service_name,
            e.client_ip,
            e.protocol,
            e.status,
            e.session_time_ms,
            e.bytes_sent,
            e.bytes_received,
            e.upstream_addr,
          );
        }
      }

      if (data.logOffsets.length > 0) {
        const offsetStmt = db.prepare(`
          INSERT OR REPLACE INTO log_offsets (host_id, log_kind, inode, byte_offset, updated_at)
          VALUES (?, ?, ?, ?, ?)
        `);
        for (const o of data.logOffsets) {
          offsetStmt.run(o.host_id, o.log_kind, o.inode, o.byte_offset, o.updated_at);
        }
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

    db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    db.exec("PRAGMA journal_mode = DELETE;");
  } finally {
    db.close();
  }
}

function asText(val: unknown, fallback = ""): string {
  if (typeof val === "string") return val;
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  return fallback;
}

export function getLogOffset(
  hostId: string,
  logKind: "http" | "stream",
): { inode: string; byteOffset: number } | null {
  const db = getDb();
  const row = db
    .prepare("SELECT inode, byte_offset FROM log_offsets WHERE host_id = ? AND log_kind = ?")
    .get(hostId, logKind);
  if (!row) return null;
  return {
    inode: asText(row.inode),
    byteOffset: Number(row.byte_offset ?? 0),
  };
}

export function saveLogOffset(
  hostId: string,
  logKind: "http" | "stream",
  inode: string,
  byteOffset: number,
): void {
  const db = getDb();
  db.prepare(
    `INSERT INTO log_offsets (host_id, log_kind, inode, byte_offset, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(host_id, log_kind) DO UPDATE SET
       inode = excluded.inode,
       byte_offset = excluded.byte_offset,
       updated_at = excluded.updated_at`,
  ).run(hostId, logKind, inode, byteOffset, new Date().toISOString());
}

export function insertHttpAccessLogs(entries: HttpAccessLogEntry[]): number {
  if (entries.length === 0) return 0;
  const db = getDb();
  const stmt = db.prepare(`
    INSERT INTO http_access_logs (
      ts, host_id, host_name, service_id, service_name, domain, client_ip,
      method, uri, status, request_time_ms, upstream_time_ms, bytes_sent,
      request_length, user_agent, referer
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  db.exec("BEGIN");
  try {
    for (const e of entries) {
      stmt.run(
        e.ts,
        e.hostId,
        e.hostName,
        e.serviceId,
        e.serviceName,
        e.domain,
        e.clientIp,
        e.method,
        e.uri,
        e.status,
        e.requestTimeMs,
        e.upstreamTimeMs,
        e.bytesSent,
        e.requestLength,
        e.userAgent,
        e.referer,
      );
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return entries.length;
}

export function insertStreamAccessLogs(entries: StreamAccessLogEntry[]): number {
  if (entries.length === 0) return 0;
  const db = getDb();
  const stmt = db.prepare(`
    INSERT INTO stream_access_logs (
      ts, host_id, host_name, service_id, service_name, client_ip,
      protocol, status, session_time_ms, bytes_sent, bytes_received, upstream_addr
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  db.exec("BEGIN");
  try {
    for (const e of entries) {
      stmt.run(
        e.ts,
        e.hostId,
        e.hostName,
        e.serviceId,
        e.serviceName,
        e.clientIp,
        e.protocol,
        e.status,
        e.sessionTimeMs,
        e.bytesSent,
        e.bytesReceived,
        e.upstreamAddr,
      );
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return entries.length;
}

/** 查询聚合流量统计、时间趋势、排行与最近明细 */
export function queryTrafficStats(query: TrafficStatsQuery = {}): TrafficStatsResponse {
  const db = getDb();
  const rangeHours = Math.max(1, Math.min(24 * 90, Number(query.rangeHours) || 24));
  const sinceTs = Date.now() - rangeHours * 3600 * 1000;
  const pageSize = Math.max(10, Math.min(100, Number(query.pageSize ?? query.limit) || 20));
  const page = Math.max(1, Math.floor(Number(query.page) || 1));
  const offset = (page - 1) * pageSize;
  const sortDir = query.sortDir === "asc" ? "ASC" : "DESC";
  const httpOrderCol =
    query.sortBy === "latency" ? "request_time_ms" : query.sortBy === "bytes" ? "bytes_sent" : "ts";
  const streamOrderCol =
    query.sortBy === "latency" ? "session_time_ms" : query.sortBy === "bytes" ? "bytes_sent" : "ts";

  const httpWhere: string[] = ["ts >= ?"];
  const httpParams: SQLInputValue[] = [sinceTs];

  const streamWhere: string[] = ["ts >= ?"];
  const streamParams: SQLInputValue[] = [sinceTs];

  if (query.serviceId) {
    httpWhere.push("service_id = ?");
    httpParams.push(query.serviceId);
    streamWhere.push("service_id = ?");
    streamParams.push(query.serviceId);
  }
  if (query.hostId) {
    httpWhere.push("host_id = ?");
    httpParams.push(query.hostId);
    streamWhere.push("host_id = ?");
    streamParams.push(query.hostId);
  }
  if (query.search?.trim()) {
    const kw = `%${query.search.trim()}%`;
    httpWhere.push("(client_ip LIKE ? OR uri LIKE ? OR user_agent LIKE ? OR domain LIKE ?)");
    httpParams.push(kw, kw, kw, kw);
    streamWhere.push("(client_ip LIKE ? OR upstream_addr LIKE ? OR service_name LIKE ?)");
    streamParams.push(kw, kw, kw);
  }

  const httpWhereSql = httpWhere.join(" AND ");
  const streamWhereSql = streamWhere.join(" AND ");

  const httpAgg = db
    .prepare(
      `SELECT
        COUNT(*) AS total_requests,
        SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END) AS error_requests,
        COUNT(DISTINCT client_ip) AS unique_ips,
        COALESCE(SUM(bytes_sent), 0) AS bytes_sent,
        COALESCE(SUM(request_length), 0) AS bytes_received,
        COALESCE(AVG(request_time_ms), 0) AS avg_latency_ms
      FROM http_access_logs
      WHERE ${httpWhereSql}`,
    )
    .get(...httpParams);

  const streamAgg = db
    .prepare(
      `SELECT
        COUNT(*) AS total_sessions,
        COALESCE(SUM(bytes_sent), 0) AS bytes_sent,
        COALESCE(SUM(bytes_received), 0) AS bytes_received
      FROM stream_access_logs
      WHERE ${streamWhereSql}`,
    )
    .get(...streamParams);

  // 时间分桶（<=24h 按小时，>24h 按天）
  const bucketMs =
    rangeHours <= 6 ? 15 * 60 * 1000 : rangeHours <= 48 ? 3600 * 1000 : 24 * 3600 * 1000;
  const timelineRows = db
    .prepare(
      `SELECT
        (ts / ?) * ? AS bucket_ts,
        COUNT(*) AS requests,
        SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END) AS errors,
        COALESCE(SUM(bytes_sent + request_length), 0) AS bytes,
        COALESCE(AVG(request_time_ms), 0) AS avg_latency_ms
      FROM http_access_logs
      WHERE ${httpWhereSql}
      GROUP BY bucket_ts
      ORDER BY bucket_ts ASC`,
    )
    .all(bucketMs, bucketMs, ...httpParams);

  const timeline = timelineRows.map((r) => {
    const d = new Date(Number(r.bucket_ts));
    const label =
      rangeHours <= 48
        ? `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`
        : `${d.getMonth() + 1}/${d.getDate()}`;
    return {
      bucket: label,
      requests: Number(r.requests ?? 0),
      errors: Number(r.errors ?? 0),
      bytes: Number(r.bytes ?? 0),
      avgLatencyMs: Number(r.avg_latency_ms ?? 0),
    };
  });

  const statusRows = db
    .prepare(
      `SELECT
        CASE
          WHEN status >= 500 THEN '5xx'
          WHEN status >= 400 THEN '4xx'
          WHEN status >= 300 THEN '3xx'
          WHEN status >= 200 THEN '2xx'
          ELSE 'Other'
        END AS grp,
        COUNT(*) AS cnt
      FROM http_access_logs
      WHERE ${httpWhereSql}
      GROUP BY grp
      ORDER BY grp ASC`,
    )
    .all(...httpParams);

  const topServicesRows = db
    .prepare(
      `SELECT
        service_id,
        service_name,
        COUNT(*) AS requests,
        COALESCE(SUM(bytes_sent + request_length), 0) AS bytes,
        COALESCE(AVG(request_time_ms), 0) AS avg_latency_ms
      FROM http_access_logs
      WHERE ${httpWhereSql}
      GROUP BY service_id, service_name
      ORDER BY requests DESC
      LIMIT 10`,
    )
    .all(...httpParams);

  const topClientsRows = db
    .prepare(
      `SELECT
        client_ip,
        COUNT(*) AS requests,
        COALESCE(SUM(bytes_sent + request_length), 0) AS bytes
      FROM http_access_logs
      WHERE ${httpWhereSql}
      GROUP BY client_ip
      ORDER BY requests DESC
      LIMIT 10`,
    )
    .all(...httpParams);

  const topUrisRows = db
    .prepare(
      `SELECT
        uri,
        COUNT(*) AS requests,
        COALESCE(AVG(request_time_ms), 0) AS avg_latency_ms
      FROM http_access_logs
      WHERE ${httpWhereSql}
      GROUP BY uri
      ORDER BY requests DESC
      LIMIT 10`,
    )
    .all(...httpParams);

  // HTTP 明细支持按状态码分组筛选与服务端分页
  const httpListWhere = [...httpWhere];
  const httpListParams = [...httpParams];
  if (query.statusGroup === "2xx") {
    httpListWhere.push("status >= 200 AND status < 300");
  } else if (query.statusGroup === "3xx") {
    httpListWhere.push("status >= 300 AND status < 400");
  } else if (query.statusGroup === "4xx") {
    httpListWhere.push("status >= 400 AND status < 500");
  } else if (query.statusGroup === "5xx") {
    httpListWhere.push("status >= 500");
  }
  const httpListWhereSql = httpListWhere.join(" AND ");

  const httpTotalRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM http_access_logs WHERE ${httpListWhereSql}`)
    .get(...httpListParams);
  const totalHttp = Number(httpTotalRow?.cnt ?? 0);
  const totalStream = Number(streamAgg?.total_sessions ?? 0);

  const recentHttpRows = db
    .prepare(
      `SELECT * FROM http_access_logs
       WHERE ${httpListWhereSql}
       ORDER BY ${httpOrderCol} ${sortDir}, id DESC
       LIMIT ? OFFSET ?`,
    )
    .all(...httpListParams, pageSize, offset);

  const recentStreamRows = db
    .prepare(
      `SELECT * FROM stream_access_logs
       WHERE ${streamWhereSql}
       ORDER BY ${streamOrderCol} ${sortDir}, id DESC
       LIMIT ? OFFSET ?`,
    )
    .all(...streamParams, pageSize, offset);

  return {
    rangeHours,
    pagination: {
      page,
      pageSize,
      totalHttp,
      totalStream,
    },
    summary: {
      totalRequests: Number(httpAgg?.total_requests ?? 0) + Number(streamAgg?.total_sessions ?? 0),
      errorRequests: Number(httpAgg?.error_requests ?? 0),
      uniqueIps: Number(httpAgg?.unique_ips ?? 0),
      totalBytesSent: Number(httpAgg?.bytes_sent ?? 0) + Number(streamAgg?.bytes_sent ?? 0),
      totalBytesReceived:
        Number(httpAgg?.bytes_received ?? 0) + Number(streamAgg?.bytes_received ?? 0),
      avgLatencyMs: Number(httpAgg?.avg_latency_ms ?? 0),
    },
    timeline,
    statusBreakdown: statusRows.map((r) => ({
      group: asText(r.grp, "Other"),
      count: Number(r.cnt ?? 0),
    })),
    topServices: topServicesRows.map((r) => ({
      serviceId: asText(r.service_id),
      serviceName: asText(r.service_name),
      requests: Number(r.requests ?? 0),
      bytes: Number(r.bytes ?? 0),
      avgLatencyMs: Number(r.avg_latency_ms ?? 0),
    })),
    topClients: topClientsRows.map((r) => ({
      clientIp: asText(r.client_ip),
      requests: Number(r.requests ?? 0),
      bytes: Number(r.bytes ?? 0),
    })),
    topUris: topUrisRows.map((r) => ({
      uri: asText(r.uri),
      requests: Number(r.requests ?? 0),
      avgLatencyMs: Number(r.avg_latency_ms ?? 0),
    })),
    recentHttp: recentHttpRows.map((r) => ({
      id: Number(r.id),
      ts: Number(r.ts),
      hostId: asText(r.host_id),
      hostName: asText(r.host_name),
      serviceId: asText(r.service_id),
      serviceName: asText(r.service_name),
      domain: asText(r.domain),
      clientIp: asText(r.client_ip),
      method: asText(r.method),
      uri: asText(r.uri),
      status: Number(r.status ?? 0),
      requestTimeMs: Number(r.request_time_ms ?? 0),
      upstreamTimeMs: Number(r.upstream_time_ms ?? 0),
      bytesSent: Number(r.bytes_sent ?? 0),
      requestLength: Number(r.request_length ?? 0),
      userAgent: asText(r.user_agent),
      referer: asText(r.referer),
    })),
    recentStream: recentStreamRows.map((r) => ({
      id: Number(r.id),
      ts: Number(r.ts),
      hostId: asText(r.host_id),
      hostName: asText(r.host_name),
      serviceId: asText(r.service_id),
      serviceName: asText(r.service_name),
      clientIp: asText(r.client_ip),
      protocol: asText(r.protocol),
      status: asText(r.status),
      sessionTimeMs: Number(r.session_time_ms ?? 0),
      bytesSent: Number(r.bytes_sent ?? 0),
      bytesReceived: Number(r.bytes_received ?? 0),
      upstreamAddr: asText(r.upstream_addr),
    })),
  };
}
