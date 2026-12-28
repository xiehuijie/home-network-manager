import {
  createHash,
  createHmac,
  randomBytes,
  scrypt,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { isWeakPassword } from "./weak-password";
import { getDataDir } from "./storage/data-dir";
import { JsonFileStore } from "./storage/json-store";
import { DATA_FILES } from "./storage/registry";

export const AUTH_COOKIE_NAME = "hnc_session";
/** 默认会话有效期：7 天（秒） */
export const SESSION_DURATION_SECONDS = 60 * 60 * 24 * 7;
export const MIN_ADMIN_PASSWORD_LENGTH = 8;
/** 运维逃生舱：在数据目录放置该文件即可临时跳过 2FA（防止恢复码耗尽后把自己锁死） */
export const MFA_BYPASS_FILE_NAME = "MFA_DISABLED";

/**
 * scrypt 参数显式固定，不依赖 Node 默认值。
 * 注意：passwordHash 的格式（scrypt$<salt>$<hex>）不含参数段，
 * 提升 cost 之前必须先把参数写进格式并兼容旧的三段式解析，否则新哈希会在下次登录时全部验不通。
 */
const SCRYPT_PARAMS = { N: 1 << 14, r: 8, p: 1, maxmem: 32 * 1024 * 1024 } as const;
const SCRYPT_SALT_BYTES = 16;
const SCRYPT_KEY_BYTES = 64;
/** 口令长度上限：scrypt 耗时随输入增长，必须给攻击面封顶 */
const MAX_PASSWORD_INPUT_LENGTH = 1024;

/**
 * scrypt 的 Promise 包装。刻意不用 util.promisify：
 * vite-plus 的测试模块运行器会对 node:crypto 打桩，promisify 在那里拿不到。
 */
function deriveScrypt(password: string, salt: string, keylen: number): Promise<Buffer> {
  return new Promise((resolvePromise, reject) => {
    scrypt(password, salt, keylen, SCRYPT_PARAMS, (error, derived) => {
      if (error) {
        reject(error);
        return;
      }
      resolvePromise(Buffer.from(derived));
    });
  });
}

export type SessionPayload = {
  role: "admin";
  iat: number;
  exp: number;
  nonce: string;
  /** 历史字段：强制改密流程遗留，仅 "full" 被视为有效 */
  scope?: string;
};

export type AuthPasswordStatus = {
  configured: boolean;
  updatedAt: string | null;
};

export type RecoveryCodeRecord = {
  hmac: string;
  usedAt: string | null;
};

export type TotpRecord = {
  secret: string;
  enabledAt: string;
  lastTimeStep?: number;
  /**
   * 恢复码 HMAC 的独立密钥。刻意不与 passwordHash 绑定：
   * 否则管理员一改密码，之前发出的 10 条恢复码会静默失效，
   * 而恢复码正是「手机丢了」时的唯一自救路径。
   */
  recoveryKey?: string;
};

export type StoredAuthRecord = {
  /**
   * 保持 1：新增字段全部可选，旧记录仍可读。
   * 若改成 2，回滚到旧镜像时会因 version 校验失败而把记录当作「未配置」，
   * 静默降级成无密码状态。
   */
  version: 1;
  passwordHash: string;
  sessionVersion: string;
  updatedAt: string;
  totp?: TotpRecord;
  recoveryCodes?: RecoveryCodeRecord[];
};

/** 认证流程中的可预期错误，携带 HTTP 状态码，避免调用方用中文文案反推状态。 */
export class AuthError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "AuthError";
    this.status = status;
  }
}

const HEX_RE = /^[0-9a-f]+$/i;

function isScryptHash(value: unknown): value is string {
  if (typeof value !== "string") {
    return false;
  }
  const parts = value.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") {
    return false;
  }
  const [, salt, derivedHex] = parts;
  return Boolean(
    salt &&
    derivedHex &&
    HEX_RE.test(salt) &&
    HEX_RE.test(derivedHex) &&
    derivedHex.length >= 64 &&
    derivedHex.length % 2 === 0,
  );
}

const authStore = new JsonFileStore<StoredAuthRecord | null>({
  filename: DATA_FILES.auth,
  createDefault: () => null,
  mode: 0o600,
  cache: true,
  normalize: (raw) => {
    const parsed = raw as Partial<StoredAuthRecord> | null;
    if (
      !parsed ||
      parsed.version !== 1 ||
      !isScryptHash(parsed.passwordHash) ||
      typeof parsed.sessionVersion !== "string" ||
      parsed.sessionVersion.length === 0
    ) {
      return null;
    }
    const totp = parsed.totp;
    const validTotp =
      totp &&
      typeof totp.secret === "string" &&
      /^[A-Z2-7]+=*$/i.test(totp.secret) &&
      typeof totp.enabledAt === "string"
        ? {
            secret: totp.secret.toUpperCase(),
            enabledAt: totp.enabledAt,
            lastTimeStep:
              typeof totp.lastTimeStep === "number" && Number.isFinite(totp.lastTimeStep)
                ? totp.lastTimeStep
                : undefined,
            recoveryKey:
              typeof totp.recoveryKey === "string" && /^[0-9a-f]{64}$/i.test(totp.recoveryKey)
                ? totp.recoveryKey.toLowerCase()
                : undefined,
          }
        : undefined;
    // 非法条目逐项丢弃而非整体失败：恢复码是一次性写入的长数组，
    // 任何一条脏数据都不该连带作废密码与 2FA。
    const recoveryCodes = Array.isArray(parsed.recoveryCodes)
      ? parsed.recoveryCodes
          .filter(
            (entry): entry is RecoveryCodeRecord =>
              !!entry &&
              typeof entry.hmac === "string" &&
              /^[0-9a-f]{64}$/i.test(entry.hmac) &&
              (entry.usedAt === null || typeof entry.usedAt === "string"),
          )
          .map((entry) => ({ hmac: entry.hmac.toLowerCase(), usedAt: entry.usedAt ?? null }))
      : undefined;
    return {
      version: 1,
      passwordHash: parsed.passwordHash,
      sessionVersion: parsed.sessionVersion,
      updatedAt:
        typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date(0).toISOString(),
      totp: validTotp,
      recoveryCodes,
    };
  },
});

function readStoredAuthRecord(): StoredAuthRecord | null {
  return authStore.readRawOrNull();
}

/**
 * 串行 read-modify-write：认证记录的判定与写入必须落在同一个临界区内，
 * 否则并发请求会同时读到「恢复码未消耗」并全部放行。
 */
function mutateAuthRecord(
  mutator: (current: StoredAuthRecord | null) => StoredAuthRecord | null,
): Promise<StoredAuthRecord | null> {
  return authStore.update((current) => mutator(current));
}

/**
 * 返回当前生效的会话版本标识（基于 mtime 缓存，无额外磁盘读开销）。
 * 供内网预览子域 Cookie 签名混入，确保修改密码或恢复备份后自动吊销旧预览凭证。
 */
export function getActiveSessionVersion(): string {
  return readStoredAuthRecord()?.sessionVersion ?? "uninitialized";
}

/** 备份恢复后主动清理内存缓存 */
export function invalidateAuthCache(): void {
  authStore.invalidateCache();
}

async function hashPasswordScrypt(password: string): Promise<string> {
  const salt = randomBytes(SCRYPT_SALT_BYTES).toString("hex");
  const derived = await deriveScrypt(password, salt, SCRYPT_KEY_BYTES);
  return `scrypt$${salt}$${derived.toString("hex")}`;
}

function parseScryptHash(storedHash: string): { salt: string; expected: Buffer } | null {
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") {
    return null;
  }
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex || !HEX_RE.test(expectedHex) || expectedHex.length % 2 !== 0) {
    return null;
  }
  return { salt, expected: Buffer.from(expectedHex, "hex") };
}

/** 异步比对：登录路径每次失败都要付出一次 scrypt，绝不能占住事件循环。 */
async function verifyScryptHashAsync(password: string, storedHash: string): Promise<boolean> {
  const parsed = parseScryptHash(storedHash);
  if (!parsed) {
    return false;
  }
  try {
    const derived = await deriveScrypt(password, parsed.salt, parsed.expected.length);
    if (derived.length !== parsed.expected.length) {
      return false;
    }
    return timingSafeEqual(derived, parsed.expected);
  } catch {
    return false;
  }
}

function verifyScryptHashSync(password: string, storedHash: string): boolean {
  const parsed = parseScryptHash(storedHash);
  if (!parsed) {
    return false;
  }
  try {
    const derived = scryptSync(password, parsed.salt, parsed.expected.length, SCRYPT_PARAMS);
    if (derived.length !== parsed.expected.length) {
      return false;
    }
    return timingSafeEqual(derived, parsed.expected);
  } catch {
    return false;
  }
}

function validateNewPassword(password: string): void {
  if (typeof password !== "string" || password.trim().length === 0) {
    throw new AuthError("密码不能为空或仅包含空白字符。", 400);
  }
  if (password.length > MAX_PASSWORD_INPUT_LENGTH) {
    throw new AuthError("密码长度超出上限。", 400);
  }
  if (password.length < MIN_ADMIN_PASSWORD_LENGTH) {
    throw new AuthError(`密码长度至少需要 ${MIN_ADMIN_PASSWORD_LENGTH} 位。`, 400);
  }
  if (isWeakPassword(password)) {
    throw new AuthError("密码过于常见，无法用于可能暴露在公网的管理面板。", 400);
  }
}

function verifyInputShape(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_PASSWORD_INPUT_LENGTH;
}

export function isValidScryptHash(storedHash: unknown): storedHash is string {
  return isScryptHash(storedHash);
}

/** 同步校验：仅供全量备份恢复这类低频管理操作使用。 */
export function verifyPasswordAgainstHash(password: string, storedHash: string): boolean {
  if (!verifyInputShape(password) || !isScryptHash(storedHash)) {
    return false;
  }
  return verifyScryptHashSync(password, storedHash);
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
    throw new AuthError("备份数据包中的管理员密码哈希格式无效。", 400);
  }
  return {
    version: 1,
    passwordHash: record.passwordHash,
    sessionVersion: randomBytes(16).toString("hex"),
    updatedAt:
      typeof record.updatedAt === "string" && record.updatedAt
        ? record.updatedAt
        : new Date().toISOString(),
    totp: record.totp,
    recoveryCodes: record.recoveryCodes,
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
  return {
    configured: stored !== null,
    updatedAt: stored?.updatedAt ?? null,
  };
}

/**
 * 会话 Token 的 HMAC 密钥：绑定密码哈希、会话版本与可选 AUTH_SECRET。
 * 未配置密码时返回 null，任何存量 Cookie 都会随之失效。
 */
export function getActiveSigningKey(): Buffer | null {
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
 * 恢复码的 HMAC 密钥。
 * 优先取 2FA 记录里的独立密钥（改密不再作废恢复码）；早期记录没有该字段时，
 * 退回按 passwordHash 派生，但刻意不含 sessionVersion——
 * 改密与 2FA 开关都会轮换 sessionVersion，若复用 getActiveSigningKey() 会静默作废全部恢复码。
 */
let recoveryKeyCache: { signature: string; key: Buffer } | null = null;

export function getRecoveryHmacKey(): Buffer | null {
  const stored = readStoredAuthRecord();
  if (!stored) {
    return null;
  }
  if (stored.totp?.recoveryKey) {
    const signature = `totp:${stored.totp.recoveryKey}`;
    if (recoveryKeyCache?.signature === signature) {
      return recoveryKeyCache.key;
    }
    const key = Buffer.from(stored.totp.recoveryKey, "hex");
    recoveryKeyCache = { signature, key };
    return key;
  }
  const legacySignature = `legacy:${stored.passwordHash}`;
  if (recoveryKeyCache?.signature === legacySignature) {
    return recoveryKeyCache.key;
  }
  const key = createHmac("sha256", stored.passwordHash)
    .update(`hnc-recovery:v1:${process.env.AUTH_SECRET ?? ""}`)
    .digest();
  recoveryKeyCache = { signature: legacySignature, key };
  return key;
}

/**
 * 常量时间密码比对，防止计时侧信道攻击。
 */
export async function verifyAdminPassword(inputPassword: string): Promise<boolean> {
  if (!verifyInputShape(inputPassword)) {
    return false;
  }
  const stored = readStoredAuthRecord();
  if (!stored) {
    return false;
  }
  return verifyScryptHashAsync(inputPassword, stored.passwordHash);
}

/**
 * 轮换会话版本：所有已签发的会话立即失效（含被窃取的旧 Cookie）。
 */
export async function rotateSessionVersion(): Promise<boolean> {
  const stored = readStoredAuthRecord();
  if (!stored) {
    return false;
  }
  const updated = await mutateAuthRecord((current) =>
    current ? { ...current, sessionVersion: randomBytes(16).toString("hex") } : null,
  );
  return updated !== null;
}

/**
 * 首次初始化配置管理员密码（仅在尚未配置过密码时允许调用）。
 */
export async function setupAdminPassword(password: string): Promise<AuthPasswordStatus> {
  if (isAdminPasswordConfigured()) {
    throw new AuthError("管理员密码已完成配置，请直接登录。", 409);
  }
  validateNewPassword(password);

  const nowIso = new Date().toISOString();
  const record: StoredAuthRecord = {
    version: 1,
    passwordHash: await hashPasswordScrypt(password),
    sessionVersion: randomBytes(16).toString("hex"),
    updatedAt: nowIso,
  };
  // 锁内二次确认：两个首次访问并发时只允许一个写入，另一个转为「已完成配置」
  await mutateAuthRecord((current) => {
    if (current) {
      throw new AuthError("管理员密码已完成配置，请直接登录。", 409);
    }
    return record;
  });

  return { configured: true, updatedAt: nowIso };
}

/**
 * 在设置页修改管理员密码：
 * 1. 校验当前密码正确；2. 校验新密码强度；
 * 3. scrypt 哈希落盘并轮换 sessionVersion 使旧会话立即失效。
 * 已注册的 2FA 与恢复码保持不变——改密不该顺带把用户锁在门外。
 */
export async function updateAdminPassword(
  currentPassword: string,
  newPassword: string,
): Promise<AuthPasswordStatus> {
  if (!isAdminPasswordConfigured()) {
    throw new AuthError("服务端尚未配置管理员密码，无法修改。", 503);
  }
  if (!(await verifyAdminPassword(currentPassword))) {
    throw new AuthError("当前密码不正确，请核对后重试。", 401);
  }
  validateNewPassword(newPassword);
  if (newPassword === currentPassword) {
    throw new AuthError("新密码不能与当前密码相同。", 400);
  }

  const nowIso = new Date().toISOString();
  const passwordHash = await hashPasswordScrypt(newPassword);
  const updated = await mutateAuthRecord((current) => {
    if (!current) {
      throw new AuthError("认证记录已变更，请重试。", 409);
    }
    return {
      version: 1,
      passwordHash,
      sessionVersion: randomBytes(16).toString("hex"),
      updatedAt: nowIso,
      totp: current.totp,
      recoveryCodes: current.recoveryCodes,
    };
  });
  if (!updated) {
    throw new AuthError("认证记录已变更，请重试。", 409);
  }

  return { configured: true, updatedAt: nowIso };
}

export type MfaStatus = {
  enabled: boolean;
  bypassedByFile: boolean;
  recoveryRemaining: number;
  recoveryTotal: number;
  enabledAt: string | null;
};

/** 是否启用了 MFA 逃生舱（运维在数据目录放置 MFA_DISABLED 文件）。 */
export function isMfaBypassActive(): boolean {
  try {
    return existsSync(join(/* turbopackIgnore: true */ getDataDir(), MFA_BYPASS_FILE_NAME));
  } catch {
    return false;
  }
}

export function getMfaStatus(): MfaStatus {
  const stored = readStoredAuthRecord();
  const recoveryCodes = stored?.recoveryCodes ?? [];
  return {
    enabled: stored?.totp !== undefined,
    bypassedByFile: isMfaBypassActive(),
    recoveryRemaining: recoveryCodes.filter((entry) => entry.usedAt === null).length,
    recoveryTotal: recoveryCodes.length,
    enabledAt: stored?.totp?.enabledAt ?? null,
  };
}

/**
 * 登记 2FA：先验证用户确实握有 Authenticator（否则可被无成本写入），再落盘并轮换会话。
 * 返回一次性展示用的恢复码明文，库内仅存 keyed HMAC。
 */
export async function enableMfa(
  secret: string,
  confirmCode: string,
  recoveryCodes: string[],
): Promise<{ recoveryCodes: string[] }> {
  const { normalizeTotpSecret, verifyTotpCode, hashRecoveryCode } = await import("./security/totp");
  const normalizedSecret = normalizeTotpSecret(secret);
  if (!normalizedSecret) {
    throw new AuthError("验证器密钥无效，请重新生成二维码。", 400);
  }

  const verification = await verifyTotpCode(normalizedSecret, confirmCode);
  if (!verification.ok) {
    throw new AuthError("验证码不正确或已过期，请重试。", 401);
  }

  // 每次启用都新生成独立密钥并随记录持久化，恢复码因此与口令生命周期解耦
  const recoveryKeyHex = randomBytes(32).toString("hex");
  const key = Buffer.from(recoveryKeyHex, "hex");

  const nowIso = new Date().toISOString();
  const hashed: RecoveryCodeRecord[] = recoveryCodes
    .map((code) => hashRecoveryCode(code, key))
    .filter((entry): entry is string => entry !== null)
    .map((hmac) => ({ hmac, usedAt: null }));

  // 锁内基于最新记录写入，避免与并发的恢复码消耗互相覆盖
  await mutateAuthRecord((current) => {
    if (!current) {
      throw new AuthError("认证记录不存在，请重新登录。", 409);
    }
    return {
      ...current,
      sessionVersion: randomBytes(16).toString("hex"),
      updatedAt: nowIso,
      totp: {
        secret: normalizedSecret,
        enabledAt: nowIso,
        lastTimeStep: verification.timeStep,
        recoveryKey: recoveryKeyHex,
      },
      recoveryCodes: hashed,
    };
  });

  return { recoveryCodes };
}

export type DisableMfaInput = {
  password: string;
  code?: string;
  recoveryCode?: string;
};

/**
 * 关闭 2FA：仅凭密码不足以关闭（那会把 2FA 降级回单因素），
 * 必须再带一个有效 TOTP 码或恢复码；文件逃生舱是唯一例外。
 */
export async function disableMfa(input: DisableMfaInput): Promise<void> {
  const stored = readStoredAuthRecord();
  if (!stored || !stored.totp) {
    throw new AuthError("当前未启用两步验证。", 409);
  }
  if (!(await verifyAdminPassword(input.password))) {
    throw new AuthError("当前密码不正确，请核对后重试。", 401);
  }
  if (!isMfaBypassActive()) {
    const verified = await verifyStoredMfaCode({
      code: input.code,
      recoveryCode: input.recoveryCode,
      consumeRecovery: false,
    });
    if (!verified.ok) {
      throw new AuthError("需要提供有效的验证器动态码或恢复码才能关闭两步验证。", 401);
    }
  }

  await mutateAuthRecord((current) =>
    current
      ? {
          ...current,
          sessionVersion: randomBytes(16).toString("hex"),
          updatedAt: new Date().toISOString(),
          totp: undefined,
          recoveryCodes: undefined,
        }
      : null,
  );
}

export type MfaVerifyInput = {
  code?: string;
  recoveryCode?: string;
  consumeRecovery?: boolean;
};

export type MfaVerifyResult = {
  ok: boolean;
  via?: "totp" | "recovery";
  recoveryRemaining?: number;
};

/**
 * 校验已启用 2FA 的记录：动态码走一次性语义（afterTimeStep），恢复码用后在锁内标记消耗。
 * 不落盘标记的话，同一条恢复码可以无限重放。
 */
export async function verifyStoredMfaCode(input: MfaVerifyInput): Promise<MfaVerifyResult> {
  const stored = readStoredAuthRecord();
  if (!stored?.totp) {
    return { ok: false };
  }

  const totpModule = await import("./security/totp");
  const totpResult = await totpModule.verifyTotpCode(
    stored.totp.secret,
    input.code ?? "",
    stored.totp.lastTimeStep,
  );
  if (totpResult.ok) {
    await mutateAuthRecord((current) => {
      if (!current?.totp) {
        throw new AuthError("认证记录已变更，请重试。", 409);
      }
      return {
        ...current,
        totp: { ...current.totp, lastTimeStep: totpResult.timeStep ?? current.totp.lastTimeStep },
      };
    });
    return { ok: true, via: "totp" };
  }

  const recoveryCode = input.recoveryCode?.trim();
  if (!recoveryCode) {
    return { ok: false };
  }

  const key = getRecoveryHmacKey();
  const codes = stored.recoveryCodes ?? [];
  if (!key || codes.length === 0) {
    return { ok: false };
  }
  const hmacKey = key;

  // 只在「未消耗」的条目里匹配：否则用后仍会命中，等于恢复码可无限重放
  const unusedSlots = (list: RecoveryCodeRecord[]): { index: number; hmac: string }[] =>
    list.reduce<{ index: number; hmac: string }[]>(
      (acc, entry, index) => (entry.usedAt === null ? [...acc, { index, hmac: entry.hmac }] : acc),
      [],
    );
  const findSlot = (slots: { index: number; hmac: string }[]) =>
    slots.length === 0
      ? -1
      : totpModule.matchRecoveryCode(
          recoveryCode,
          slots.map((slot) => ({ hmac: slot.hmac })),
          hmacKey,
        );

  if (input.consumeRecovery === false) {
    // 关闭 2FA 前的预览式校验：只看当前快照，不落盘
    const slots = unusedSlots(codes);
    if (findSlot(slots) < 0) {
      return { ok: false };
    }
    return { ok: true, via: "recovery", recoveryRemaining: slots.length - 1 };
  }

  // 消耗式校验：匹配与标记必须落在同一个临界区内。
  // 判定若留在锁外，并发请求会同时读到「未消耗」并全部登录成功——一张恢复码会变成多张门票。
  let consumed = false;
  const updated = await mutateAuthRecord((current) => {
    if (!current) {
      throw new AuthError("认证记录已变更，请重试。", 409);
    }
    const latest = [...(current.recoveryCodes ?? [])];
    const slots = unusedSlots(latest);
    const hit = findSlot(slots);
    if (hit < 0) {
      return current;
    }
    const target = slots[hit].index;
    latest[target] = { ...latest[target], usedAt: new Date().toISOString() };
    consumed = true;
    return { ...current, recoveryCodes: latest };
  });

  if (!consumed) {
    return { ok: false };
  }

  return {
    ok: true,
    via: "recovery",
    recoveryRemaining: (updated?.recoveryCodes ?? []).filter((entry) => entry.usedAt === null)
      .length,
  };
}

/**
 * 签发无状态管理员会话 Token。
 */
export function createSessionToken(nowMs: number = Date.now()): string {
  const signingKey = getActiveSigningKey();
  if (!signingKey) {
    throw new AuthError("管理员密码尚未配置，无法签发会话。", 503);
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
    const parsed = JSON.parse(raw) as Partial<SessionPayload> & { t?: unknown };
    const nowSec = Math.floor((nowMs ?? Date.now()) / 1000);

    if (
      parsed.role !== "admin" ||
      typeof parsed.iat !== "number" ||
      typeof parsed.exp !== "number" ||
      typeof parsed.nonce !== "string" ||
      parsed.exp <= nowSec ||
      // 与 MFA 挑战令牌做域分离：带 purpose 标记的 token 永远不能当会话用
      typeof parsed.t === "string" ||
      // 强制改密流程已下线，存量 setup 作用域会话一律拒绝
      (parsed.scope !== undefined && parsed.scope !== "full")
    ) {
      return null;
    }

    return { role: parsed.role, iat: parsed.iat, exp: parsed.exp, nonce: parsed.nonce };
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
