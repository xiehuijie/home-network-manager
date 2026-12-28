import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { isWeakPassword } from "./weak-password";
import { createJsonStore, getDataDir } from "./storage/json-store";
import {
  SchemaError,
  fLiteral,
  fNumber,
  fOptional,
  fString,
  object,
  withFallback,
  type Field,
} from "./storage/schema";

export const AUTH_COOKIE_NAME = "hnc_session";
/** 默认会话有效期：7 天（秒） */
export const SESSION_DURATION_SECONDS = 60 * 60 * 24 * 7;
export const MIN_ADMIN_PASSWORD_LENGTH = 8;
export const MFA_BYPASS_FILE_NAME = "MFA_DISABLED";

/** 数据目录解析已归共通存储层，这里转出以保持既有引用点可用。 */
export { getDataDir };

/**
 * scrypt 参数显式固定，不依赖 Node 默认值。
 * 注意：StoredAuthRecord 的哈希格式（scrypt$<salt>$<hex>）不含参数段，
 * 因此提升 cost 之前必须先把参数写进格式并兼容旧的三段式解析，否则新哈希会在下次登录时全部验不通。
 */
const SCRYPT_PARAMS = { N: 1 << 14, r: 8, p: 1, maxmem: 32 * 1024 * 1024 } as const;
const SCRYPT_SALT_BYTES = 16;
const SCRYPT_KEY_BYTES = 64;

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

export type SessionScope = "full" | "setup";

export type SessionPayload = {
  role: "admin";
  iat: number;
  exp: number;
  nonce: string;
  /** 缺省视为 "full"，保证签发于强制改密之前的存量 Cookie 仍可用 */
  scope?: SessionScope;
};

export type AuthPasswordSource = "custom" | "initial" | "unconfigured";

export type AuthPasswordStatus = {
  source: AuthPasswordSource;
  updatedAt: string | null;
  /** 当前生效的是环境变量里的初始密码，登录后必须先改密 */
  mustChangePassword: boolean;
  /** 初始密码命中弱口令清单且未显式放行，登录会在比对之前被拒绝 */
  weakPasswordRejected: boolean;
};

export type RecoveryCodeRecord = {
  hmac: string;
  usedAt: string | null;
};

export type TotpRecord = {
  secret: string;
  enabledAt: string;
  lastTimeStep?: number;
};

type StoredAuthRecord = {
  /**
   * 保持 1：新增字段全部可选，旧记录仍可读。
   * 若改成 2，回滚到旧镜像时会因 version 校验失败而把记录当作「未配置」，
   * 静默降级为仅认环境变量初始密码。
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

/** usedAt 以 null 表示未消耗；共通 DSL 没有可空串字段，这里补一个并复用 SchemaError。 */
const fStringOrNull = (): Field<string | null> => ({
  parse: (raw) => {
    if (raw === null || raw === undefined) {
      return null;
    }
    if (typeof raw !== "string") {
      throw new SchemaError("expected string or null");
    }
    return raw;
  },
});

const totpRecordField = object({
  // 只接受规范化的无填充 base32；otplib 13 还要求解出 >=16 字节
  secret: fString({ pattern: /^[A-Z2-7]{16,128}$/ }),
  enabledAt: fString({ nonEmpty: true }),
  lastTimeStep: fOptional(fNumber({ int: true, min: 0 })),
});

const recoveryCodeField = object({
  hmac: fString({ pattern: /^[0-9a-f]{64}$/ }),
  usedAt: withFallback(fStringOrNull(), () => null),
});

/** 可选数组：缺失/null 视为未启用；逐项里非法的直接丢弃而非整体失败。 */
const fOptionalCodeArray = (): Field<RecoveryCodeRecord[] | undefined> => ({
  parse: (raw) => {
    if (raw === undefined || raw === null) {
      return undefined;
    }
    if (!Array.isArray(raw)) {
      throw new SchemaError("expected array");
    }
    return raw
      .filter((entry) => typeof entry === "object" && entry !== null)
      .map((entry) => recoveryCodeField.parse(entry));
  },
});

/**
 * 读走共通层的同步读（Server Component 与 proxy 每请求验签都需同步），
 * 写进进程内文件锁并用唯一临时名原子替换 —— 恢复码「命中即消耗」的读改写因此在锁内完成，
 * 两个并发登录不会再互相覆盖已消耗状态。
 */
const authRecordField = object({
  version: fLiteral<1>(1),
  passwordHash: fString({ pattern: /^scrypt\$[0-9a-f]+\$[0-9a-f]+$/ }),
  sessionVersion: fString({ nonEmpty: true }),
  updatedAt: withFallback(fOptional(fString()), () => new Date(0).toISOString()),
  totp: fOptional(totpRecordField),
  recoveryCodes: fOptionalCodeArray(),
});

const authStore = createJsonStore<StoredAuthRecord>("auth.json", authRecordField);

function readStoredAuthRecord(): StoredAuthRecord | null {
  return authStore.read();
}

async function writeStoredAuthRecord(record: StoredAuthRecord): Promise<void> {
  await authStore.write(record);
}

/** 供设置页等外部模块安全地读取当前记录快照（不含写入能力）。 */
export function getStoredAuthSnapshot(): {
  hasCustomPassword: boolean;
  mfaEnabled: boolean;
  recoveryRemaining: number;
  recoveryTotal: number;
  totpEnabledAt: string | null;
} {
  const stored = readStoredAuthRecord();
  const recoveryCodes = stored?.recoveryCodes ?? [];
  return {
    hasCustomPassword: stored !== null,
    mfaEnabled: stored?.totp !== undefined,
    recoveryRemaining: recoveryCodes.filter((entry) => entry.usedAt === null).length,
    recoveryTotal: recoveryCodes.length,
    totpEnabledAt: stored?.totp?.enabledAt ?? null,
  };
}

async function hashPasswordScrypt(password: string): Promise<string> {
  const salt = randomBytes(SCRYPT_SALT_BYTES).toString("hex");
  const derived = await deriveScrypt(password, salt, SCRYPT_KEY_BYTES);
  return `scrypt$${salt}$${derived.toString("hex")}`;
}

async function verifyScryptHash(password: string, storedHash: string): Promise<boolean> {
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
    if (expectedBuf.length === 0) {
      return false;
    }
    const derivedBuf = await deriveScrypt(password, salt, expectedBuf.length);
    if (derivedBuf.length !== expectedBuf.length) {
      return false;
    }
    return timingSafeEqual(derivedBuf, expectedBuf);
  } catch {
    return false;
  }
}

/**
 * 环境变量初始口令的惰性 scrypt 校验器（仅存于内存，不落盘）。
 * 替代原先的快速 SHA-256 比对：那会让未改密的实例成为可离线高速爆破的口令 oracle。
 */
type EnvPasswordVerifier = { salt: string; derived: Buffer };
let envVerifier: { fingerprint: string; verifier: EnvPasswordVerifier } | null = null;
let envVerifierPending: Promise<EnvPasswordVerifier> | null = null;

function getEnvPasswordFingerprint(initialPassword: string): string {
  return createHash("sha256").update(`hnc-env-pw:${initialPassword}`).digest("hex");
}

async function getEnvPasswordVerifier(initialPassword: string): Promise<EnvPasswordVerifier> {
  const fingerprint = getEnvPasswordFingerprint(initialPassword);
  if (envVerifier && envVerifier.fingerprint === fingerprint) {
    return envVerifier.verifier;
  }

  if (!envVerifierPending) {
    envVerifierPending = (async () => {
      const salt = randomBytes(SCRYPT_SALT_BYTES).toString("hex");
      const derived = await deriveScrypt(initialPassword, salt, SCRYPT_KEY_BYTES);
      const verifier = { salt, derived };
      envVerifier = { fingerprint, verifier };
      return verifier;
    })();
  }

  try {
    return await envVerifierPending;
  } finally {
    envVerifierPending = null;
  }
}

/**
 * 读取环境变量中的初始管理员密码。
 * 优先读取 INITIAL_ADMIN_PASSWORD，并向后兼容旧的 ADMIN_PASSWORD。
 * 不加 NEXT_PUBLIC_ 前缀，确保仅在服务端运行时可读。
 */
export function getInitialAdminPassword(): string | null {
  const initial = process.env.INITIAL_ADMIN_PASSWORD;
  if (initial && initial.trim().length > 0) {
    return initial;
  }
  const legacy = process.env.ADMIN_PASSWORD;
  if (legacy && legacy.trim().length > 0) {
    return legacy;
  }
  return null;
}

/** @deprecated 请使用 getInitialAdminPassword() 或 isAdminPasswordConfigured() */
export function getAdminPassword(): string | null {
  return getInitialAdminPassword();
}

/**
 * 判断服务端是否已具备可用管理员密码（已持久化自定义密码或配置了初始密码）。
 */
export function isAdminPasswordConfigured(): boolean {
  return readStoredAuthRecord() !== null || getInitialAdminPassword() !== null;
}

function isEnvTruthy(name: string): boolean {
  return process.env[name]?.trim() === "true";
}

/** 未持久化自定义密码时，必须先改密；ALLOW_FORCED_CHANGE_SKIP=true 仅供本地开发绕过。 */
export function isForcedPasswordChangeRequired(): boolean {
  if (readStoredAuthRecord() !== null) {
    return false;
  }
  return !isEnvTruthy("ALLOW_FORCED_CHANGE_SKIP");
}

export function isWeakInitialPasswordGateActive(): boolean {
  if (readStoredAuthRecord() !== null) {
    return false;
  }
  if (isEnvTruthy("ALLOW_WEAK_INITIAL_PASSWORD")) {
    return false;
  }
  const initial = getInitialAdminPassword();
  return initial !== null && isWeakPassword(initial);
}

/** 是否启用了 MFA 逃生舱（运维在数据目录放置 MFA_DISABLED 文件）。 */
export function isMfaBypassActive(): boolean {
  return existsSync(join(getDataDir(), MFA_BYPASS_FILE_NAME));
}

/**
 * 获取当前管理员密码配置状态，供设置页展示。
 */
export function getAuthPasswordStatus(): AuthPasswordStatus {
  const stored = readStoredAuthRecord();
  if (stored) {
    return {
      source: "custom",
      updatedAt: stored.updatedAt,
      mustChangePassword: false,
      weakPasswordRejected: false,
    };
  }
  if (getInitialAdminPassword()) {
    return {
      source: "initial",
      updatedAt: null,
      mustChangePassword: isForcedPasswordChangeRequired(),
      weakPasswordRejected: isWeakInitialPasswordGateActive(),
    };
  }
  return {
    source: "unconfigured",
    updatedAt: null,
    mustChangePassword: false,
    weakPasswordRejected: false,
  };
}

/**
 * 生成用于会话 Token 签名的 HMAC 密钥。
 * 绑定当前生效的密码凭证（自定义密码哈希与会话版本，或初始密码）以及可选的 AUTH_SECRET；
 * 一旦密码变更，所有旧会话将立即失效。
 */
export function getActiveSigningKey(): Buffer | null {
  const extraSecret = process.env.AUTH_SECRET ?? "";
  const stored = readStoredAuthRecord();
  if (stored) {
    return createHash("sha256")
      .update(
        `home-network-configuration:v2:${stored.passwordHash}:${stored.sessionVersion}:${extraSecret}`,
      )
      .digest();
  }

  const initialPassword = getInitialAdminPassword();
  if (!initialPassword) {
    return null;
  }

  return createHash("sha256")
    .update(`home-network-configuration:v1:${initialPassword}:${extraSecret}`)
    .digest();
}

/**
 * 恢复码的 HMAC 密钥。刻意不含 sessionVersion：
 * 改密与 2FA 开关都会轮换 sessionVersion，若复用 getActiveSigningKey() 会静默作废全部恢复码。
 */
let recoveryKeyCache: { passwordHash: string; key: Buffer } | null = null;

export function getRecoveryHmacKey(): Buffer | null {
  const stored = readStoredAuthRecord();
  if (!stored) {
    return null;
  }
  if (recoveryKeyCache && recoveryKeyCache.passwordHash === stored.passwordHash) {
    return recoveryKeyCache.key;
  }
  const key = createHmac("sha256", stored.passwordHash)
    .update(`hnc-recovery:v1:${process.env.AUTH_SECRET ?? ""}`)
    .digest();
  recoveryKeyCache = { passwordHash: stored.passwordHash, key };
  return key;
}

/**
 * 常量时间密码比对，防止计时侧信道攻击。
 * 若已在设置页修改过密码，则仅校验自定义密码哈希，初始密码不再有效。
 */
export async function verifyAdminPassword(inputPassword: string): Promise<boolean> {
  if (!inputPassword) {
    return false;
  }

  const stored = readStoredAuthRecord();
  if (stored) {
    return verifyScryptHash(inputPassword, stored.passwordHash);
  }

  const initialPassword = getInitialAdminPassword();
  if (!initialPassword) {
    return false;
  }

  const { salt, derived } = await getEnvPasswordVerifier(initialPassword);
  const inputBuf = await deriveScrypt(inputPassword, salt, derived.length);
  if (inputBuf.length !== derived.length) {
    return false;
  }
  return timingSafeEqual(inputBuf, derived);
}

/**
 * 轮换会话版本：所有已签发的会话立即失效（含被窃取的旧 Cookie）。
 */
export async function rotateSessionVersion(): Promise<boolean> {
  const stored = readStoredAuthRecord();
  if (!stored) {
    return false;
  }
  await writeStoredAuthRecord({ ...stored, sessionVersion: randomBytes(16).toString("hex") });
  return true;
}

/**
 * 在设置页修改管理员密码：
 * 1. 校验当前密码正确；
 * 2. 校验新密码长度与有效性；
 * 3. 使用 scrypt 加盐哈希持久化至 data/auth.json，并轮换 sessionVersion 使旧会话立即失效。
 * 自定义密码生效后，环境变量里的初始密码即刻失效，强制改密流程随之退出。
 */
export async function updateAdminPassword(
  currentPassword: string,
  newPassword: string,
): Promise<AuthPasswordStatus> {
  if (!isAdminPasswordConfigured()) {
    throw new AuthError("服务端尚未配置管理员密码，无法修改。", 503);
  }

  if (!verifyInputShape(currentPassword) || !(await verifyAdminPassword(currentPassword))) {
    throw new AuthError("当前密码不正确，请核对后重试。", 401);
  }

  if (newPassword.trim().length === 0) {
    throw new AuthError("新密码不能为空或仅包含空白字符。", 400);
  }

  if (newPassword.length < MIN_ADMIN_PASSWORD_LENGTH) {
    throw new AuthError(`新密码长度至少需要 ${MIN_ADMIN_PASSWORD_LENGTH} 位。`, 400);
  }

  if (isWeakPassword(newPassword)) {
    throw new AuthError("新密码过于常见，无法用于公网暴露的管理面板。", 400);
  }

  if (newPassword === currentPassword) {
    throw new AuthError("新密码不能与当前密码相同。", 400);
  }

  const nowIso = new Date().toISOString();
  const previous = readStoredAuthRecord();
  const record: StoredAuthRecord = {
    version: 1,
    passwordHash: await hashPasswordScrypt(newPassword),
    sessionVersion: randomBytes(16).toString("hex"),
    updatedAt: nowIso,
    // 改密不影响已注册的 2FA；若希望连 2FA 一起重置，请显式走关闭流程
    totp: previous?.totp,
    recoveryCodes: previous?.recoveryCodes,
  };
  await writeStoredAuthRecord(record);

  return {
    source: "custom",
    updatedAt: nowIso,
    mustChangePassword: false,
    weakPasswordRejected: false,
  };
}

function verifyInputShape(value: string): boolean {
  return typeof value === "string" && value.length > 0 && value.length <= 1024;
}

export type MfaStatus = {
  enabled: boolean;
  bypassedByFile: boolean;
  recoveryRemaining: number;
  recoveryTotal: number;
  enabledAt: string | null;
};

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

  const key = getRecoveryHmacKey();
  if (!key) {
    throw new AuthError("无法派生恢复码密钥，请先完成密码修改。", 503);
  }

  const nowIso = new Date().toISOString();
  const hashed: RecoveryCodeRecord[] = recoveryCodes
    .map((code) => hashRecoveryCode(code, key))
    .filter((entry): entry is string => entry !== null)
    .map((hmac) => ({ hmac, usedAt: null }));

  // 在锁内基于最新记录写入，避免与并发的恢复码消耗互相覆盖
  await authStore.mutate((current) => {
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
 * 必须再带一个有效 TOTP 码或恢复码；文件逃生舱是唯一例外，由 isMfaBypassActive() 显式承担。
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

  await writeStoredAuthRecord({
    ...stored,
    sessionVersion: randomBytes(16).toString("hex"),
    updatedAt: new Date().toISOString(),
    totp: undefined,
    recoveryCodes: undefined,
  });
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
    await authStore.mutate((current) => {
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
  // 判定若留在锁外，并发请求会同时读到「未消耗」并全部登录成功 —— 一张恢复码会变成多张门票。
  let consumed = false;
  const updated = await authStore.mutate((current) => {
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
    recoveryRemaining: (updated.recoveryCodes ?? []).filter((entry) => entry.usedAt === null)
      .length,
  };
}

/**
 * 签发无状态管理员会话 Token。
 */
export function createSessionToken(
  nowMs: number = Date.now(),
  scope: SessionScope = "full",
): string {
  const signingKey = getActiveSigningKey();
  if (!signingKey) {
    throw new AuthError("INITIAL_ADMIN_PASSWORD (or ADMIN_PASSWORD) is not configured.", 503);
  }

  const iat = Math.floor(nowMs / 1000);
  const payload: SessionPayload = {
    role: "admin",
    iat,
    exp: iat + SESSION_DURATION_SECONDS,
    nonce: randomBytes(12).toString("base64url"),
    scope,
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
      typeof parsed.t === "string"
    ) {
      return null;
    }

    if (parsed.scope !== undefined && parsed.scope !== "full" && parsed.scope !== "setup") {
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
