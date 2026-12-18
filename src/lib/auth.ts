import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const AUTH_COOKIE_NAME = "hnc_session";
/** 默认会话有效期：7 天（秒） */
export const SESSION_DURATION_SECONDS = 60 * 60 * 24 * 7;
export const MIN_ADMIN_PASSWORD_LENGTH = 8;

export type SessionPayload = {
  role: "admin";
  iat: number;
  exp: number;
  nonce: string;
};

export type AuthPasswordStatus = {
  configured: boolean;
  updatedAt: string | null;
};

export type StoredAuthRecord = {
  version: 1;
  passwordHash: string;
  sessionVersion: string;
  updatedAt: string;
};

function getDataDir(): string {
  const custom = process.env.DATA_DIR?.trim();
  return custom ? resolve(custom) : resolve(process.cwd(), "data");
}

function getAuthFilePath(): string {
  return join(getDataDir(), "auth.json");
}

function readStoredAuthRecord(): StoredAuthRecord | null {
  const filePath = getAuthFilePath();
  if (!existsSync(filePath)) {
    return null;
  }

  try {
    const raw = readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as Partial<StoredAuthRecord>;
    if (
      parsed.version !== 1 ||
      typeof parsed.passwordHash !== "string" ||
      !parsed.passwordHash.startsWith("scrypt$") ||
      typeof parsed.sessionVersion !== "string" ||
      parsed.sessionVersion.length === 0
    ) {
      return null;
    }

    return {
      version: 1,
      passwordHash: parsed.passwordHash,
      sessionVersion: parsed.sessionVersion,
      updatedAt:
        typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date(0).toISOString(),
    };
  } catch {
    return null;
  }
}

function writeStoredAuthRecord(record: StoredAuthRecord): void {
  const dir = getDataDir();
  mkdirSync(dir, { recursive: true });
  const filePath = getAuthFilePath();
  const tempPath = `${filePath}.tmp`;
  writeFileSync(tempPath, JSON.stringify(record, null, 2), "utf8");
  renameSync(tempPath, filePath);
}

function hashPasswordScrypt(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(password, salt, 64).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

function verifyScryptHash(password: string, storedHash: string): boolean {
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") {
    return false;
  }
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) {
    return false;
  }
  try {
    const expectedBuf = Buffer.from(expectedHex, "hex");
    const derivedBuf = scryptSync(password, salt, expectedBuf.length);
    if (derivedBuf.length !== expectedBuf.length) {
      return false;
    }
    return timingSafeEqual(derivedBuf, expectedBuf);
  } catch {
    return false;
  }
}

function validateNewPassword(password: string): void {
  if (password.trim().length === 0) {
    throw new Error("密码不能为空或仅包含空白字符。");
  }
  if (password.length < MIN_ADMIN_PASSWORD_LENGTH) {
    throw new Error(`密码长度至少需要 ${MIN_ADMIN_PASSWORD_LENGTH} 位。`);
  }
}

export function isValidScryptHash(storedHash: unknown): storedHash is string {
  if (typeof storedHash !== "string") {
    return false;
  }
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") {
    return false;
  }
  const [, salt, expectedHex] = parts;
  return Boolean(
    salt &&
    expectedHex &&
    /^[a-f0-9]+$/i.test(salt) &&
    /^[a-f0-9]+$/i.test(expectedHex) &&
    expectedHex.length >= 64 &&
    expectedHex.length % 2 === 0,
  );
}

export function verifyPasswordAgainstHash(password: string, storedHash: string): boolean {
  if (!password || !isValidScryptHash(storedHash)) {
    return false;
  }
  return verifyScryptHash(password, storedHash);
}

/**
 * 导出当前管理员密码哈希记录供全量备份使用。
 */
export function exportAuthRecordForBackup(): StoredAuthRecord | null {
  return readStoredAuthRecord();
}

/**
 * 基于备份包中的认证记录构造恢复记录：
 * 保留原密码 scrypt 哈希与更新时间，同时强制轮换 sessionVersion 以立即失效旧设备登录会话。
 */
export function createRestoredAuthRecord(record: StoredAuthRecord): StoredAuthRecord {
  if (!isValidScryptHash(record.passwordHash)) {
    throw new Error("备份数据包中的管理员密码哈希格式无效。");
  }
  return {
    version: 1,
    passwordHash: record.passwordHash,
    sessionVersion: randomBytes(16).toString("hex"),
    updatedAt:
      typeof record.updatedAt === "string" && record.updatedAt
        ? record.updatedAt
        : new Date().toISOString(),
  };
}

/**
 * 判断服务端是否已完成管理员密码初始化配置（持久化在 DATA_DIR/auth.json）。
 */
export function isAdminPasswordConfigured(): boolean {
  return readStoredAuthRecord() !== null;
}

/**
 * 获取当前管理员密码配置状态，供登录页与设置页展示。
 */
export function getAuthPasswordStatus(): AuthPasswordStatus {
  const stored = readStoredAuthRecord();
  if (stored) {
    return {
      configured: true,
      updatedAt: stored.updatedAt,
    };
  }
  return {
    configured: false,
    updatedAt: null,
  };
}

/**
 * 生成用于会话 Token 签名的 HMAC 密钥。
 * 绑定当前持久化的密码哈希、会话版本以及可选的 AUTH_SECRET；
 * 一旦密码变更或 auth.json 被删除重置，所有旧会话将立即失效。
 */
function getActiveSigningKey(): Buffer | null {
  const stored = readStoredAuthRecord();
  if (!stored) {
    return null;
  }
  const extraSecret = process.env.AUTH_SECRET ?? "";
  return createHash("sha256")
    .update(
      `home-network-configuration:v2:${stored.passwordHash}:${stored.sessionVersion}:${extraSecret}`,
    )
    .digest();
}

/**
 * 常量时间密码比对，防止计时侧信道攻击。
 */
export function verifyAdminPassword(inputPassword: string): boolean {
  if (!inputPassword) {
    return false;
  }

  const stored = readStoredAuthRecord();
  if (!stored) {
    return false;
  }

  return verifyScryptHash(inputPassword, stored.passwordHash);
}

/**
 * 首次初始化配置管理员密码（仅在尚未配置过密码时允许调用）。
 */
export function setupAdminPassword(password: string): AuthPasswordStatus {
  if (isAdminPasswordConfigured()) {
    throw new Error("管理员密码已完成配置，请直接登录。");
  }

  validateNewPassword(password);

  const nowIso = new Date().toISOString();
  const record: StoredAuthRecord = {
    version: 1,
    passwordHash: hashPasswordScrypt(password),
    sessionVersion: randomBytes(16).toString("hex"),
    updatedAt: nowIso,
  };
  writeStoredAuthRecord(record);

  return {
    configured: true,
    updatedAt: nowIso,
  };
}

/**
 * 在设置页修改管理员密码：
 * 1. 校验当前密码正确；
 * 2. 校验新密码长度与有效性；
 * 3. 使用 scrypt 加盐哈希持久化至 DATA_DIR/auth.json，并轮换 sessionVersion 使旧会话立即失效。
 */
export function updateAdminPassword(
  currentPassword: string,
  newPassword: string,
): AuthPasswordStatus {
  if (!isAdminPasswordConfigured()) {
    throw new Error("服务端尚未配置管理员密码，无法修改。");
  }

  if (!verifyAdminPassword(currentPassword)) {
    throw new Error("当前密码不正确，请核对后重试。");
  }

  validateNewPassword(newPassword);

  if (newPassword === currentPassword) {
    throw new Error("新密码不能与当前密码相同。");
  }

  const nowIso = new Date().toISOString();
  const record: StoredAuthRecord = {
    version: 1,
    passwordHash: hashPasswordScrypt(newPassword),
    sessionVersion: randomBytes(16).toString("hex"),
    updatedAt: nowIso,
  };
  writeStoredAuthRecord(record);

  return {
    configured: true,
    updatedAt: nowIso,
  };
}

/**
 * 签发无状态管理员会话 Token。
 */
export function createSessionToken(nowMs: number = Date.now()): string {
  const signingKey = getActiveSigningKey();
  if (!signingKey) {
    throw new Error("Admin password has not been configured yet.");
  }

  const iat = Math.floor(nowMs / 1000);
  const payload: SessionPayload = {
    role: "admin",
    iat,
    exp: iat + SESSION_DURATION_SECONDS,
    nonce: randomBytes(12).toString("base64url"),
  };

  const encodedPayload = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signature = createHmac("sha256", signingKey).update(encodedPayload).digest("base64url");

  return `${encodedPayload}.${signature}`;
}

/**
 * 校验无状态会话 Token 的签名与有效期。
 */
export function verifySessionToken(
  token: string | undefined | null,
  nowMs?: number,
): SessionPayload | null {
  if (!token) {
    return null;
  }

  const signingKey = getActiveSigningKey();
  if (!signingKey) {
    return null;
  }

  const parts = token.split(".");
  if (parts.length !== 2) {
    return null;
  }

  const [encodedPayload, providedSignature] = parts;
  if (!encodedPayload || !providedSignature) {
    return null;
  }

  const expectedSignature = createHmac("sha256", signingKey)
    .update(encodedPayload)
    .digest("base64url");

  const providedBuf = Buffer.from(providedSignature, "utf8");
  const expectedBuf = Buffer.from(expectedSignature, "utf8");
  if (providedBuf.length !== expectedBuf.length || !timingSafeEqual(providedBuf, expectedBuf)) {
    return null;
  }

  try {
    const raw = Buffer.from(encodedPayload, "base64url").toString("utf8");
    const parsed = JSON.parse(raw) as Partial<SessionPayload>;
    const nowSec = Math.floor((nowMs ?? Date.now()) / 1000);

    if (
      parsed.role !== "admin" ||
      typeof parsed.iat !== "number" ||
      typeof parsed.exp !== "number" ||
      typeof parsed.nonce !== "string" ||
      parsed.exp <= nowSec
    ) {
      return null;
    }

    return parsed as SessionPayload;
  } catch {
    return null;
  }
}

/**
 * 清洗并校验登录后回跳路径，防止开放重定向漏洞。
 */
export function sanitizeRedirectPath(nextPath: string | null | undefined): string {
  if (!nextPath || !nextPath.startsWith("/") || nextPath.startsWith("//")) {
    return "/dashboard";
  }
  if (nextPath === "/" || nextPath.startsWith("/login")) {
    return "/dashboard";
  }
  return nextPath;
}
