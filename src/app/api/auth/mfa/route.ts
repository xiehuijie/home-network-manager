import { NextResponse } from "next/server";

import {
  isForcedPasswordChangeRequired,
  sanitizeRedirectPath,
  verifyStoredMfaCode,
} from "@/lib/auth";
import { resolveBucketKeys } from "@/lib/net/client-ip";
import { appendAuthAudit } from "@/lib/security/audit";
import { invalidateMfaChallenge, validateMfaChallenge } from "@/lib/security/mfa-challenge";
import { getRateLimiter } from "@/lib/security/rate-limit";
import { setServerSessionCookie } from "@/lib/session";

/**
 * 登录第二因素（TOTP / 恢复码）校验端点。
 * 挑战令牌由 /api/auth/login 在口令通过后签发；本端点校验通过后才写会话 Cookie。
 */
export async function POST(request: Request) {
  let body: { challenge?: unknown; code?: unknown; recoveryCode?: unknown };
  try {
    body = (await request.json()) as {
      challenge?: unknown;
      code?: unknown;
      recoveryCode?: unknown;
    };
  } catch {
    return NextResponse.json({ ok: false, error: "请求体格式无效。" }, { status: 400 });
  }

  const challengeToken = typeof body.challenge === "string" ? body.challenge : "";
  if (!challengeToken) {
    return NextResponse.json(
      { ok: false, error: "缺少两步验证挑战令牌，请重新登录。" },
      { status: 400 },
    );
  }

  // 挑战无效/过期一律 400，让前端退回第一步重新登录；不进入限流路径，避免浪费 nonce 桶
  const challenge = validateMfaChallenge(challengeToken);
  if (!challenge.ok) {
    appendAuthAudit("mfa.blocked", {
      detail: `invalid challenge (${challenge.reason})`,
      dedupeKey: `mfa-invalid-challenge`,
    });
    return NextResponse.json(
      { ok: false, code: "challenge_invalid", error: "验证会话已过期，请重新登录。" },
      { status: 400 },
    );
  }

  const keys = resolveBucketKeys(request.headers);
  const limiter = getRateLimiter();
  const sharedKey = keys.sharedKey;

  // 每个挑战 nonce 独立计数（mfaChallenge 桶），并叠加 mfaShared 共享桶兜底：
  // 批量签发新挑战也绕不过同一 hostClass+host 的计数
  const verdict = limiter.check("mfaChallenge", challenge.nonce);
  const sharedVerdict = limiter.check("mfaShared", sharedKey);
  if (!verdict.allowed || !sharedVerdict.allowed) {
    const retryAfterSeconds = !verdict.allowed
      ? verdict.retryAfterSeconds
      : sharedVerdict.allowed
        ? 0
        : sharedVerdict.retryAfterSeconds;
    appendAuthAudit("mfa.blocked", {
      ipKey: keys.ipKey,
      dedupeKey: sharedKey,
      detail: `retryAfterSeconds=${retryAfterSeconds}`,
    });
    return NextResponse.json(
      {
        ok: false,
        code: "rate_limited",
        error: `验证码尝试次数过多，请在 ${retryAfterSeconds} 秒后重试。`,
        retryAfterSeconds,
      },
      {
        status: 429,
        headers: { "Retry-After": String(retryAfterSeconds) },
      },
    );
  }

  const code = typeof body.code === "string" ? body.code : "";
  const recoveryCode = typeof body.recoveryCode === "string" ? body.recoveryCode : "";

  // 脏输入绝不允许以 500 形式冒到登录页：任何异常统一收敛为验证失败
  let verified: Awaited<ReturnType<typeof verifyStoredMfaCode>> = { ok: false };
  try {
    verified = await verifyStoredMfaCode({
      code: code || undefined,
      recoveryCode: recoveryCode || undefined,
      consumeRecovery: true,
    });
  } catch {
    verified = { ok: false };
  }

  if (!verified.ok) {
    limiter.recordFailure("mfaChallenge", challenge.nonce);
    limiter.recordFailure("mfaShared", sharedKey);
    appendAuthAudit("mfa.fail", {
      ipKey: keys.ipKey,
      detail: recoveryCode ? "invalid recovery code" : "invalid code",
    });
    return NextResponse.json(
      { ok: false, error: "验证码不正确或已失效，请重试。" },
      { status: 401 },
    );
  }

  if (verified.via === "recovery") {
    appendAuthAudit("recovery.use", {
      ipKey: keys.ipKey,
      detail: `remaining=${verified.recoveryRemaining ?? 0}`,
    });
  }

  limiter.clearSuccess("mfaChallenge", challenge.nonce);

  const scope = isForcedPasswordChangeRequired() ? ("setup" as const) : ("full" as const);
  await setServerSessionCookie(scope);

  // 挑战一次性：成功即销毁，防止同一令牌被重放
  invalidateMfaChallenge(challenge.nonce);
  appendAuthAudit("mfa.success", {
    ipKey: keys.ipKey,
    detail: `via=${verified.via ?? "totp"} scope=${scope}`,
  });

  return NextResponse.json({
    ok: true,
    mustChangePassword: scope === "setup",
    redirectTo:
      scope === "setup" ? "/setup/password-change" : sanitizeRedirectPath(challenge.next ?? null),
  });
}
