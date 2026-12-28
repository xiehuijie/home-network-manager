import { appendFile, mkdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";

// 注：刻意用相对路径而非 "@/lib/auth" —— 本仓库 vite-plus/test 运行器不解析 tsconfig paths 别名。
import { getDataDir } from "../storage/data-dir";

/**
 * 认证审计日志（安全加固计划 Step 4）。
 *
 * 铁律：
 * 1. 审计失败**绝不影响认证主流程** —— 所有 fs 操作（含 mkdir）都在 try/catch 内，
 *    写入走 `fs.promises.appendFile(...).catch(() => {})`；
 * 2. 绝不记录口令、TOTP secret/验证码、恢复码、token —— 落盘 JSON 只允许白名单字段，
 *    `detail` 命中敏感赋值模式（password=… / token=… 等）时整体替换为 `[redacted]`，
 *    UA 类长文本仅按 `detail` 传入时截断到 120 字符；
 * 3. `login.blocked` 这类高频拒绝按 `dedupeKey` 去重（60 秒窗口），
 *    否则日志本身会变成 DoS 放大器。
 */

export type AuthAuditEvent =
  | "login.success"
  | "login.fail"
  | "login.blocked"
  | "setup.success"
  | "setup.fail"
  | "mfa.required"
  | "mfa.success"
  | "mfa.fail"
  | "mfa.blocked"
  | "mfa.setup"
  | "mfa.disable"
  | "mfa.bypassed"
  | "recovery.use"
  | "recovery.exhausted"
  | "password.change"
  | "logout";

export type AuthAuditFields = {
  ipClass?: string;
  ipKey?: string | null;
  outcome?: "ok" | "deny";
  detail?: string;
  dedupeKey?: string;
};

const DEDUPE_WINDOW_MS = 60_000;
const DEDUPE_MAX_ENTRIES = 1_000;
const DETAIL_MAX_CHARS = 120;
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;

/**
 * 命中即整体脱敏，宁可丢一条 detail 也绝不让凭据落盘。
 * \b 边界避免 cooldown=880s 这类无害运维串误伤 code=。
 */
const SENSITIVE_DETAIL_PATTERN =
  /\b(?:password|passwd|secret|token|cookie|authorization|api_?key|otp|totp|code)s?\b\s*[:=]/i;

export function getAuditLogPath(): string {
  return join(getDataDir(), "audit", "auth.jsonl");
}

/** dedupeKey → 上次写入时间（进程内；重启后自然重置，可接受）。 */
const lastWritten = new Map<string, number>();

function shouldDedupe(key: string, nowMs: number): boolean {
  const previous = lastWritten.get(key);
  if (previous !== undefined && nowMs - previous < DEDUPE_WINDOW_MS) {
    return true;
  }
  if (lastWritten.size >= DEDUPE_MAX_ENTRIES) {
    // 简单防泄漏：整体清空而不是做 LRU，去重窗口本就是尽力而为。
    lastWritten.clear();
  }
  lastWritten.set(key, nowMs);
  return false;
}

function sanitizeDetail(raw: string): string {
  const text = String(raw)
    .replace(/[\r\n]+/g, " ")
    .trim();
  if (SENSITIVE_DETAIL_PATTERN.test(text)) {
    return "[redacted]";
  }
  return text.slice(0, DETAIL_MAX_CHARS);
}

function getMaxBytes(): number {
  const parsed = Number.parseInt(process.env.AUDIT_LOG_MAX_BYTES ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_MAX_BYTES;
}

/** 串行写队列：轮换的 stat→rename→append 必须原子地针对同一文件序列。 */
let queue: Promise<void> = Promise.resolve();

/** 仅供测试等待入队写入完成；生产代码不得依赖。 */
export function flushAuditWrites(): Promise<void> {
  return queue;
}

async function writeLine(line: string): Promise<void> {
  try {
    const path = getAuditLogPath();
    const dir = join(getDataDir(), "audit");
    // mkdir 也在 try/catch 之内：数据目录不可写时静默放弃本条审计。
    await mkdir(dir, { recursive: true });

    const maxBytes = getMaxBytes();
    try {
      const info = await stat(path);
      if (info.size > maxBytes) {
        // 保留一代历史：先清掉旧代再 rename（Windows 上 rename 不会覆盖已存在的目标）。
        await rm(`${path}.1`, { force: true }).catch(() => {});
        await rename(path, `${path}.1`).catch(() => {});
      }
    } catch {
      // 文件不存在 → 无需轮换
    }

    await appendFile(path, `${line}\n`, "utf8");
  } catch {
    // 审计失败绝不影响认证主流程。
  }
}

export function appendAuthAudit(event: AuthAuditEvent, fields?: AuthAuditFields): void {
  try {
    if (fields?.dedupeKey && shouldDedupe(fields.dedupeKey, Date.now())) {
      return;
    }

    const record: Record<string, unknown> = { ts: new Date().toISOString(), event };
    if (fields?.ipClass !== undefined) {
      record.ipClass = fields.ipClass;
    }
    if (fields?.ipKey !== undefined) {
      record.ipKey = fields.ipKey;
    }
    if (fields?.outcome !== undefined) {
      record.outcome = fields.outcome;
    }
    if (fields?.detail !== undefined) {
      record.detail = sanitizeDetail(fields.detail);
    }

    const line = JSON.stringify(record);
    // writeLine 内部已全量 catch，这里再兜底一层，队列永不 rejected。
    queue = queue.then(() => writeLine(line)).catch(() => {});
  } catch {
    // 任何同步异常同样吞掉。
  }
}

/** 仅供测试：清空白名单外的进程内状态。 */
export function resetAuditDedupe(): void {
  lastWritten.clear();
}
