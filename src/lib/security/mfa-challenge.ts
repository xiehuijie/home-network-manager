import { randomBytes, createHmac, timingSafeEqual } from "node:crypto";

// 注：刻意用相对路径而非 "@/lib/auth" —— 本仓库 vite-plus/test 运行器不解析 tsconfig paths 别名。
import { getActiveSigningKey } from "../auth";

/**
 * MFA 中间挑战令牌（安全加固计划 Step 7c）。
 *
 * 两步登录：密码通过后先签发短时效挑战令牌，/api/auth/mfa 验证 TOTP/恢复码时消费它。
 *
 * 域分离（双向互不可用，测试锁定）：
 * 1. HMAC 输入带 `"mfa-challenge:v1:"` purpose 前缀，而 createSessionToken 签的是裸 payload；
 * 2. 挑战 payload 含字符串字段 `t:"mfa"`，而 verifySessionToken 明确拒绝含字符串 `t` 的 payload。
 *
 * 单次使用靠服务端 nonce 注册表：令牌本身无状态可离线验签，但注册表是**进程内**的，
 * 容器重启即清空（与限流同样接受单容器前提，计划「已知取舍」）。
 */

export const MFA_CHALLENGE_TTL_SECONDS = 300;

const HMAC_DOMAIN_PREFIX = "mfa-challenge:v1:";
const NONCE_REGISTRY_CAP = 1000;

export type IssuedChallenge = { token: string; nonce: string; expiresAtSec: number };

export type ConsumeResult =
  | { ok: true; nonce: string; next: string | null }
  | { ok: false; reason: "invalid" | "expired" | "unknown" };

/** nonce → 过期时刻（ms，真实时钟）。插入序即过期序，超限淘汰最旧。 */
const liveNonces = new Map<string, number>();

const sweepTimer = setInterval(() => {
  const now = Date.now();
  for (const [nonce, expiresAtMs] of Array.from(liveNonces.entries())) {
    if (expiresAtMs <= now) {
      liveNonces.delete(nonce);
    }
  }
}, 60_000);
sweepTimer.unref?.();

function registerNonce(nonce: string, expiresAtMs: number): void {
  if (liveNonces.has(nonce)) {
    liveNonces.delete(nonce);
  } else if (liveNonces.size >= NONCE_REGISTRY_CAP) {
    const oldest = liveNonces.keys().next().value;
    if (oldest !== undefined) {
      liveNonces.delete(oldest);
    }
  }
  liveNonces.set(nonce, expiresAtMs);
}

/**
 * 签发挑战令牌；无可用签名密钥（未配置任何管理员口令）时返回 null，调用方按 503 处理。
 * `next` 为登录成功后的回跳路径，随令牌携带以免第二步重新信任客户端输入。
 */
export function issueMfaChallenge(next: string | null): IssuedChallenge | null {
  const key = getActiveSigningKey();
  if (!key) {
    return null;
  }

  const nonce = randomBytes(12).toString("base64url");
  const iat = Math.floor(Date.now() / 1000);
  const expiresAtSec = iat + MFA_CHALLENGE_TTL_SECONDS;
  const payload = { t: "mfa" as const, nonce, iat, exp: expiresAtSec, next };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signature = createHmac("sha256", key)
    .update(`${HMAC_DOMAIN_PREFIX}${encoded}`)
    .digest("base64url");

  registerNonce(nonce, Date.now() + MFA_CHALLENGE_TTL_SECONDS * 1000);
  return { token: `${encoded}.${signature}`, nonce, expiresAtSec };
}

function safeSignatureEqual(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * 校验挑战令牌：签名、时效、注册表存活三者齐备才算有效，但**不销毁** nonce。
 * 一次性由调用方在 MFA 成功后显式 `invalidateMfaChallenge(nonce)` 完成；
 * 失败次数由调用方用 `mfaChallenge` 桶以 nonce 为键限制（同一挑战 ≤5 次尝试）。
 * 之所以校验时不删：删了就等于「输错一位动态码即作废整个挑战」，
 * 既让 5 次容错形同虚设，也逼用户重走一遍密码步骤。
 * 所有解析失败统一收敛为 `{ok:false,reason:"invalid"}`，不区分细节、不抛异常。
 */
export function validateMfaChallenge(token: string, nowMs: number = Date.now()): ConsumeResult {
  const key = getActiveSigningKey();
  if (!key || typeof token !== "string" || token.length === 0) {
    return { ok: false, reason: "invalid" };
  }

  const dot = token.indexOf(".");
  if (dot <= 0 || dot === token.length - 1 || token.indexOf(".", dot + 1) !== -1) {
    return { ok: false, reason: "invalid" };
  }
  const encoded = token.slice(0, dot);
  const providedSignature = token.slice(dot + 1);

  const expectedSignature = createHmac("sha256", key)
    .update(`${HMAC_DOMAIN_PREFIX}${encoded}`)
    .digest("base64url");
  if (!safeSignatureEqual(providedSignature, expectedSignature)) {
    return { ok: false, reason: "invalid" };
  }

  let payload: { t?: unknown; nonce?: unknown; exp?: unknown; next?: unknown };
  try {
    payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return { ok: false, reason: "invalid" };
  }
  if (
    payload.t !== "mfa" ||
    typeof payload.nonce !== "string" ||
    payload.nonce.length === 0 ||
    typeof payload.exp !== "number"
  ) {
    return { ok: false, reason: "invalid" };
  }

  if (Math.floor(nowMs / 1000) >= payload.exp) {
    liveNonces.delete(payload.nonce);
    return { ok: false, reason: "expired" };
  }

  const registeredExpiry = liveNonces.get(payload.nonce);
  if (registeredExpiry === undefined) {
    // 验签与时效都通过但注册表没有：已作废、已清扫或进程重启过。
    return { ok: false, reason: "unknown" };
  }

  return {
    ok: true,
    nonce: payload.nonce,
    next: typeof payload.next === "string" ? payload.next : null,
  };
}

/** 显式作废（如密码步骤后的表单被用户放弃、或 MFA 成功后收尾）。 */
export function invalidateMfaChallenge(nonce: string): void {
  liveNonces.delete(nonce);
}

/** 仅供测试。 */
export function resetMfaChallenges(): void {
  liveNonces.clear();
}
