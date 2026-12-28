/**
 * 共通 JSON 文档存储层：统一 DATA_DIR 解析、原子写、schema 校验与进程内互斥。
 * - 读：syncRead 供 Server Component / 同步路径使用（锁外读，rename 保证不会读到半截文件）；
 * - 写：mutate 在进程内按文件加锁，读-改-写整体串行，消除“两个请求交错读改写”的丢更新竞态；
 * - 写盘：唯一临时文件名 + rename 原子替换，修复固定 .tmp 后缀并发互踩的问题。
 * 单进程模型；多副本部署需换用带外锁或数据库。
 */

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import { SchemaError, type Field } from "./schema";

export function getDataDir(): string {
  const custom = process.env.DATA_DIR?.trim();
  return custom ? resolve(custom) : resolve(process.cwd(), "data");
}

/** 原子写入 JSON 文档（唯一临时名，失败时清理，不影响既有文件） */
export function atomicWriteJson(filePath: string, value: unknown): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = join(dir, `.${basename(filePath)}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    writeFileSync(tmpPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
    renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      /* 清理失败不影响主错误 */
    }
    throw err;
  }
}

export type ParseFailure = {
  filePath: string;
  reason: "json" | "schema";
  message: string;
};

export type JsonStore<T> = {
  readonly filePath: string;
  /** 锁外快照读；文件缺失或解析失败返回 null */
  read: () => T | null;
  /** 锁内整写 */
  write: (value: T) => Promise<T>;
  /** 锁内读-改-写；mutator 抛错则不落盘 */
  mutate: (mutator: (current: T | null) => T) => Promise<T>;
  /** 同步读（供 Server Component 同步路径），解析失败返回 null 并记录原因 */
  readSafe: (onFailure?: (failure: ParseFailure) => void) => T | null;
};

export function createJsonStore<T>(fileName: string, schema: Field<T>): JsonStore<T> {
  const filePath = () => join(getDataDir(), fileName);
  let chain: Promise<unknown> = Promise.resolve();

  const parseRaw = (): T | null => {
    const target = filePath();
    if (!existsSync(target)) {
      return null;
    }
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(readFileSync(target, "utf8"));
    } catch {
      return null;
    }
    try {
      return schema.parse(parsedJson);
    } catch {
      return null;
    }
  };

  const readSafe: JsonStore<T>["readSafe"] = (onFailure) => {
    const target = filePath();
    if (!existsSync(target)) {
      return null;
    }
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(readFileSync(target, "utf8"));
    } catch (err) {
      onFailure?.({
        filePath: target,
        reason: "json",
        message: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
    try {
      return schema.parse(parsedJson);
    } catch (err) {
      onFailure?.({
        filePath: target,
        reason: "schema",
        message: err instanceof SchemaError ? err.message : String(err),
      });
      return null;
    }
  };

  return {
    get filePath() {
      return filePath();
    },
    read: () => parseRaw(),
    readSafe,
    write: (value) => {
      const run = () => {
        atomicWriteJson(filePath(), value);
        return value;
      };
      const next = chain.then(run, run);
      chain = next.catch(() => undefined);
      return next;
    },
    mutate: (mutator) => {
      const run = () => {
        const current = parseRaw();
        const nextValue = mutator(current);
        atomicWriteJson(filePath(), nextValue);
        return nextValue;
      };
      const next = chain.then(run, run);
      chain = next.catch(() => undefined);
      return next;
    },
  };
}
