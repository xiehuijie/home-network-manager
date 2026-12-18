import type { DatabaseSync } from "node:sqlite";

export type SqliteMigrationStep = {
  /** 目标版本号（必须为严格递增的正整数，从 1 起） */
  version: number;
  /** 迁移说明（用于日志或诊断） */
  description: string;
  /** 在事务内执行的 DDL/DML 升级逻辑 */
  up: (db: DatabaseSync) => void;
};

/**
 * 读取 SQLite 内置的 `PRAGMA user_version` 整数版本号。
 */
export function getSqliteUserVersion(db: DatabaseSync): number {
  const row = db.prepare("PRAGMA user_version").get() as { user_version?: number } | undefined;
  return Number(row?.user_version ?? 0);
}

/**
 * 基于 SQLite 原生 `PRAGMA user_version` 执行确定性、事务化的渐进 Schema 迁移：
 * - 按 `version` 升序仅执行高于当前 `user_version` 的步骤；
 * - 每个迁移步骤与 `PRAGMA user_version = <version>` 在同一事务内原子提交，失败自动回滚；
 * - 零外部依赖，兼容 Node.js 24 原生 `node:sqlite` 与 Next.js standalone 构建。
 */
export function runSqliteMigrations(
  db: DatabaseSync,
  steps: readonly SqliteMigrationStep[],
): number {
  const sorted = [...steps].sort((a, b) => a.version - b.version);
  let current = getSqliteUserVersion(db);

  for (const step of sorted) {
    if (!Number.isInteger(step.version) || step.version <= 0) {
      throw new Error(`Invalid SQLite migration version: ${String(step.version)}`);
    }
    if (step.version <= current) {
      continue;
    }

    db.exec("BEGIN IMMEDIATE");
    try {
      step.up(db);
      db.exec(`PRAGMA user_version = ${step.version}`);
      db.exec("COMMIT");
      current = step.version;
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // ignore rollback error
      }
      throw err;
    }
  }

  return current;
}
