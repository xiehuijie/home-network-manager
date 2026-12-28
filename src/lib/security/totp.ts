import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import { generateSecret, generateURI, verify } from "otplib";

export const TOTP_ISSUER = "Home Network Manager";
const TOTP_DIGITS = 6;
const TOTP_PERIOD = 30;
/** 容差单位是「秒」而非窗口数；[过, 未] 允许手机慢 1 个周期、快 1 个周期 */
const TOTP_EPOCH_TOLERANCE: [number, number] = [TOTP_PERIOD, TOTP_PERIOD];
/** 恢复码明文 20 个 hex 字符 ≈ 80 bit；校验走 keyed HMAC，绝不用 scrypt（10 次/请求会耗尽线程池） */
const RECOVERY_CODE_BYTES = 10;

export type TotpVerification = {
  ok: boolean;
  timeStep?: number;
};

/**
 * 清洗用户粘贴的 secret：去掉空格、连字符、尾随填充，统一大写。
 * otplib 13 对非法 base32 与过短 secret 一律抛错，这里先归一化再交给库。
 */
export function normalizeTotpSecret(raw: string): string | null {
  const cleaned = raw.toUpperCase().replace(/[\s-]/g, "").replace(/=+$/g, "");
  if (cleaned.length < 16 || cleaned.length > 128 || !/^[A-Z2-7]+$/.test(cleaned)) {
    return null;
  }
  // 32 字符 = 20 字节，是 otplib guardrail（>=16 字节）下的标准长度
  return cleaned;
}

/** 只接受 6 位数字；其余（含空串、超长、带字母）直接判失败，不进库。 */
function normalizeTotpToken(raw: string): string | null {
  const digits = raw.replace(/\D/g, "");
  return digits.length === TOTP_DIGITS ? digits : null;
}

/**
 * 校验动态码。afterTimeStep 传入上次成功的时间步即可得到「同一周期内单次可用」语义。
 * 库对脏输入抛错，这里全部收敛为 false，绝不让异常冒到登录页。
 */
export async function verifyTotpCode(
  secret: string,
  token: string,
  afterTimeStep?: number,
): Promise<TotpVerification> {
  const normalizedSecret = normalizeTotpSecret(secret);
  const normalizedToken = normalizeTotpToken(token ?? "");
  if (!normalizedSecret || !normalizedToken) {
    return { ok: false };
  }

  try {
    const result = await verify({
      secret: normalizedSecret,
      token: normalizedToken,
      digits: TOTP_DIGITS,
      period: TOTP_PERIOD,
      epochTolerance: TOTP_EPOCH_TOLERANCE,
      ...(afterTimeStep !== undefined && Number.isSafeInteger(afterTimeStep) && afterTimeStep >= 0
        ? { afterTimeStep }
        : {}),
    });
    if (!result.valid) {
      return { ok: false };
    }
    const timeStep = "timeStep" in result ? result.timeStep : undefined;
    return { ok: true, timeStep: typeof timeStep === "number" ? timeStep : undefined };
  } catch {
    return { ok: false };
  }
}

/** otpauth URI 的 label 会被拼进 `issuer:label` 路径段，需去掉可破坏结构的字符。 */
function sanitizeLabel(raw: string): string {
  const cleaned = raw
    .replace(/[\r\n\t]/g, "")
    .replace(/[/?#&:]/g, "-")
    .replace(/[^A-Za-z0-9 ._@-]/g, "")
    .trim();
  return cleaned.slice(0, 64) || "admin";
}

export function generateTotpSecret(): string {
  // v13 中 length 单位是字节（默认 20 = 160 bit），返回无填充 base32
  return generateSecret({ length: 20 });
}

export function buildOtpauthUri(secret: string, label: string): string {
  const normalizedSecret = normalizeTotpSecret(secret);
  if (!normalizedSecret) {
    throw new Error("无效的 TOTP 密钥");
  }
  // issuer 与 label 都必须显式给出：缺失时 otplib 不会抛错，而是产出 `X:undefined` 的坏 URI
  return generateURI({
    issuer: TOTP_ISSUER,
    label: sanitizeLabel(label),
    secret: normalizedSecret,
    digits: TOTP_DIGITS,
    period: TOTP_PERIOD,
  });
}

export type TotpSetup = {
  secret: string;
  otpauthUri: string;
  qrDataUrl: string;
};

/** 仅在启用向导内使用，不落盘；确认码通过后由 auth.ts 写入。 */
export async function createTotpSetup(label: string): Promise<TotpSetup> {
  const secret = generateTotpSecret();
  const otpauthUri = buildOtpauthUri(secret, label);
  const QRCode = (await import("qrcode")).default;
  const qrDataUrl = await QRCode.toDataURL(otpauthUri, { width: 256, margin: 1 });
  return { secret, otpauthUri, qrDataUrl };
}

function normalizeRecoveryCode(raw: string): string | null {
  const cleaned = raw.toLowerCase().replace(/[^0-9a-f]/g, "");
  return cleaned.length === RECOVERY_CODE_BYTES * 2 ? cleaned : null;
}

/** 展示形式：每 5 字符一组，便于手抄（不影响归一化后的校验）。 */
function formatRecoveryCode(hex: string): string {
  return hex.replace(/(.{5})(?=.)/g, "$1-");
}

export function generateRecoveryCodes(count = 10): string[] {
  const codes = new Set<string>();
  while (codes.size < count) {
    codes.add(formatRecoveryCode(randomBytes(RECOVERY_CODE_BYTES).toString("hex")));
  }
  return [...codes];
}

function digestRecoveryCode(normalized: string, key: Buffer): string {
  return createHmac("sha256", key).update(`hnc-recovery:v1:${normalized}`).digest("hex");
}

export function hashRecoveryCode(code: string, key: Buffer): string | null {
  const normalized = normalizeRecoveryCode(code);
  return normalized ? digestRecoveryCode(normalized, key) : null;
}

/**
 * 匹配恢复码在列表中的下标；未命中返回 -1。
 * 遍历全部记录而非提前 return，避免计时差异泄露命中位置。
 */
export function matchRecoveryCode(
  input: string,
  records: readonly { hmac: string }[],
  key: Buffer,
): number {
  const normalized = normalizeRecoveryCode(input);
  if (!normalized) {
    return -1;
  }
  const candidate = Buffer.from(digestRecoveryCode(normalized, key), "utf8");

  let matched = -1;
  for (let index = 0; index < records.length; index += 1) {
    const stored = Buffer.from(records[index].hmac, "utf8");
    if (stored.length !== candidate.length) {
      continue;
    }
    if (timingSafeEqual(stored, candidate) && matched < 0) {
      matched = index;
    }
  }
  return matched;
}
