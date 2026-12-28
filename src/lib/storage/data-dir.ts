import fs from "node:fs";
import path from "node:path";

/**
 * 统一的数据目录解析工具。
 * 替换原本散落在 12 个模块中的重复 `getDataDir()` 实现。
 */
export function getDataDir(): string {
  return process.env.DATA_DIR?.trim() || path.join(process.cwd(), "data");
}

export function resolveDataPath(...segments: string[]): string {
  return path.join(/*turbopackIgnore: true*/ getDataDir(), ...segments);
}

export function ensureDataDir(...subSegments: string[]): string {
  const dir =
    subSegments.length > 0
      ? path.join(/*turbopackIgnore: true*/ getDataDir(), ...subSegments)
      : getDataDir();
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}
