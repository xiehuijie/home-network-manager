import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { getDataDir } from "./data-dir";

export interface JsonFileStoreOptions<T> {
  /** 相对于 DATA_DIR 的文件名，如 `"ssh-hosts.json"` */
  filename: string;
  /** 文件不存在或解析失败时的默认值工厂 */
  createDefault: () => T;
  /** 可选自定义归一化/校验函数（支持 Zod parse 或向后兼容迁移） */
  normalize?: (raw: unknown) => T;
  /** 文件权限模式（如 auth.json / ssh-hosts.json 使用 0o600） */
  mode?: number;
  /** 是否开启基于 statSync (mtimeMs + ino + size) 的内存缓存 */
  cache?: boolean;
}

interface CacheEntry<T> {
  filePath: string;
  mtimeMs: number;
  ino: number;
  size: number;
  value: T;
}

/** 进程内按文件路径串行化的异步写锁，防止并发 read-modify-write 丢更新 */
const fileLocks = new Map<string, Promise<void>>();

/**
 * 原子写入文件：使用进程 PID + 随机 UUID 生成唯一临时文件再 renameSync，
 * 彻底消除多并发写入共享固定 `.tmp` 导致的 ENOENT 竞态与内容覆盖。
 */
export function atomicWriteFileSync(
  filePath: string,
  data: string | Buffer,
  options?: { mode?: number },
): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`;
  try {
    fs.writeFileSync(
      tmpPath,
      data,
      typeof data === "string"
        ? { encoding: "utf8", mode: options?.mode }
        : { mode: options?.mode },
    );
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

/**
 * 在解析失败时将损坏文件备份为 `*.corrupt.<timestamp>.bak`，避免后续写入静默覆写丢失数据。
 */
function backupCorruptFile(filePath: string, reason: unknown): void {
  try {
    if (!fs.existsSync(filePath)) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const backupPath = `${filePath}.corrupt.${stamp}.bak`;
    fs.copyFileSync(filePath, backupPath);
    console.error(
      `[storage] 检测到损坏的配置文件 ${path.basename(filePath)}，已备份至 ${path.basename(backupPath)}:`,
      reason instanceof Error ? reason.message : String(reason),
    );
  } catch (backupErr) {
    console.error(`[storage] 备份损坏文件 ${filePath} 失败:`, backupErr);
  }
}

/**
 * 统一的 JSON 配置文件持久化封装：
 * - 唯一临时文件 + renameSync 原子写入；
 * - 损坏文件自动备份留证，不再静默清空；
 * - 可选基于 statSync 的内存缓存（适用于高频读取的 auth.json）；
 * - 提供 `withLock` / `update` 序列化并发异步写操作。
 */
export class JsonFileStore<T> {
  private readonly options: JsonFileStoreOptions<T>;
  private cacheEntry: CacheEntry<T> | null = null;

  constructor(options: JsonFileStoreOptions<T>) {
    this.options = options;
  }

  get filename(): string {
    return this.options.filename;
  }

  getFilePath(): string {
    return path.join(getDataDir(), this.options.filename);
  }

  exists(): boolean {
    return fs.existsSync(this.getFilePath());
  }

  invalidateCache(): void {
    this.cacheEntry = null;
  }

  /**
   * 同步读取原始文件；若文件不存在返回 null，若损坏则自动备份并返回 null。
   */
  readRawOrNull(): T | null {
    const filePath = this.getFilePath();

    if (this.options.cache) {
      let stat: fs.Stats;
      try {
        stat = fs.statSync(filePath);
      } catch {
        this.cacheEntry = null;
        return null;
      }
      if (
        this.cacheEntry &&
        this.cacheEntry.filePath === filePath &&
        this.cacheEntry.mtimeMs === stat.mtimeMs &&
        this.cacheEntry.ino === stat.ino &&
        this.cacheEntry.size === stat.size
      ) {
        return this.cacheEntry.value;
      }
      try {
        const raw = fs.readFileSync(filePath, "utf8");
        const parsed: unknown = JSON.parse(raw);
        const value = this.options.normalize ? this.options.normalize(parsed) : (parsed as T);
        this.cacheEntry = {
          filePath,
          mtimeMs: stat.mtimeMs,
          ino: stat.ino,
          size: stat.size,
          value,
        };
        return value;
      } catch (err) {
        this.cacheEntry = null;
        backupCorruptFile(filePath, err);
        return null;
      }
    }

    if (!fs.existsSync(filePath)) {
      return null;
    }
    try {
      const raw = fs.readFileSync(filePath, "utf8");
      const parsed: unknown = JSON.parse(raw);
      return this.options.normalize ? this.options.normalize(parsed) : (parsed as T);
    } catch (err) {
      backupCorruptFile(filePath, err);
      return null;
    }
  }

  /**
   * 同步读取并归一化；若不存在或损坏返回默认值。
   */
  read(): T {
    return this.readRawOrNull() ?? this.options.createDefault();
  }

  /**
   * 同步原子写入，并更新/失效缓存。
   */
  write(value: T): void {
    const filePath = this.getFilePath();
    const content = `${JSON.stringify(value, null, 2)}\n`;
    atomicWriteFileSync(filePath, content, { mode: this.options.mode });
    if (this.options.cache) {
      try {
        const stat = fs.statSync(filePath);
        this.cacheEntry = {
          filePath,
          mtimeMs: stat.mtimeMs,
          ino: stat.ino,
          size: stat.size,
          value,
        };
      } catch {
        this.cacheEntry = null;
      }
    }
  }

  /**
   * 串行执行异步 read-modify-write，避免并发丢失更新。
   */
  async withLock<R>(fn: () => Promise<R> | R): Promise<R> {
    const filePath = this.getFilePath();
    const prev = fileLocks.get(filePath) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = prev.then(() => next);
    fileLocks.set(filePath, chained);

    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (fileLocks.get(filePath) === chained) {
        fileLocks.delete(filePath);
      }
    }
  }

  /**
   * 串行读取 -> 变换 -> 原子写回。
   */
  async update(mutator: (current: T) => T | Promise<T>): Promise<T> {
    return this.withLock(async () => {
      const current = this.read();
      const updated = await mutator(current);
      this.write(updated);
      return updated;
    });
  }
}
