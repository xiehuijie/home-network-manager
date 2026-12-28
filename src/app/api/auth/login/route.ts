import { NextResponse } from "next/server";

import {
  getMfaStatus,
  isAdminPasswordConfigured,
  isForcedPasswordChangeRequired,
  isMfaBypassActive,
  isWeakInitialPasswordGateActive,
  sanitizeRedirectPath,
  verifyAdminPassword,
} from "@/lib/auth";
import { resolveBucketKeys } from "@/lib/net/client-ip";
import { appendAuthAudit } from "@/lib/security/audit";
import { issueMfaChallenge, MFA_CHALLENGE_TTL_SECONDS } from "@/lib/security/mfa-challenge";
import { getRateLimiter } from "@/lib/security/rate-limit";
import { setServerSessionCookie } from "@/lib/session";

export async function POST(request: Request) {
  // 顺序刻意是：先解析双桶键并做限流检查，再走任何会触发 scrypt 的口令比对，
  // 保证被锁定时不消耗服务端算力。
  const keys = resolveBucketKeys(request.headers);
  const limiter = getRateLimiter();

  const attempt = limiter.checkAuthAttempt(keys);
  if (!attempt.allowed) {
    // dedupeKey = sharedKey：同一次锁定期内只落一条审计，日志自身不能成为 DoS 载体
    appendAuthAudit("login.blocked", {
      ipKey: keys.ipKey,
      dedupeKey: keys.sharedKey,
      detail: `retryAfterSeconds=${attempt.retryAfterSeconds}`,
    });
    return NextResponse.json(
      {
        ok: false,
        code: "rate_limited",
        error: `尝试次数过多，请在 ${attempt.retryAfterSeconds} 秒后重试。`,
        retryAfterSeconds: attempt.retryAfterSeconds,
      },
      {
        status: 429,
        headers: { "Retry-After": String(attempt.retryAfterSeconds) },
      },
    );
  }

  if (!isAdminPasswordConfigured()) {
    return NextResponse.json(
      {
        ok: false,
        error: "服务端未配置初始管理员密码环境变量 INITIAL_ADMIN_PASSWORD，请检查配置后重试。",
      },
      { status: 500 },
    );
  }

  let body: { password?: unknown; next?: unknown };
  try {
    body = (await request.json()) as { password?: unknown; next?: unknown };
  } catch {
    return NextResponse.json({ ok: false, error: "请求体格式无效。" }, { status: 400 });
  }

  const password = typeof body.password === "string" ? body.password : "";
  if (!password) {
    return NextResponse.json({ ok: false, error: "请输入管理员密码。" }, { status: 400 });
  }

  // 弱口令门放在哈希比对之前：默认弱初始口令连一次 scrypt 都不配消耗
  if (isWeakInitialPasswordGateActive()) {
    limiter.consumeAuthFailure(keys);
    appendAuthAudit("login.weak_rejected", {
      ipKey: keys.ipKey,
      dedupeKey: keys.sharedKey,
      detail: "initial password matches the weak-password list",
    });
    return NextResponse.json(
      {
        ok: false,
        code: "weak_initial_password",
        error:
          "当前配置的初始管理员密码命中常见弱口令清单，为避免公网爆破已被拒绝。请修改 .env 中的 INITIAL_ADMIN_PASSWORD 为高强度密码后重试。",
      },
      { status: 403 },
    );
  }

  if (!(await verifyAdminPassword(password))) {
    limiter.consumeAuthFailure(keys);
    appendAuthAudit("login.fail", { ipKey: keys.ipKey, detail: "incorrect password" });
    return NextResponse.json({ ok: false, error: "管理员密码错误，请重试。" }, { status: 401 });
  }

  const mfa = getMfaStatus();
  if (mfa.enabled && !isMfaBypassActive()) {
    // 口令只是第一因素：此分支绝不写会话 Cookie，必须再过一步 TOTP/恢复码
    const challenge = issueMfaChallenge(
      sanitizeRedirectPath(typeof body.next === "string" ? body.next : null),
    );
    if (!challenge) {
      appendAuthAudit("mfa.blocked", { ipKey: keys.ipKey, detail: "challenge issuance failed" });
      return NextResponse.json(
        { ok: false, error: "两步验证挑战签发失败，请稍后重试。" },
        { status: 503 },
      );
    }
    appendAuthAudit("mfa.required", { ipKey: keys.ipKey });
    return NextResponse.json({
      ok: true,
      mfaRequired: true,
      challenge: challenge.token,
      expiresIn: MFA_CHALLENGE_TTL_SECONDS,
    });
  }

  if (mfa.enabled && isMfaBypassActive()) {
    // 逃生舱（DATA_DIR/MFA_DISABLED）被使用必须留下审计痕迹
    appendAuthAudit("mfa.bypassed", {
      ipKey: keys.ipKey,
      dedupeKey: keys.sharedKey,
      detail: "MFA_DISABLED escape file present",
    });
  }

  limiter.clearAuthFailure(keys);

  // 口令验证通过但仍在用环境变量初始密码 → 只签发受限的 setup 作用域会话
  const scope = isForcedPasswordChangeRequired() ? ("setup" as const) : ("full" as const);
  await setServerSessionCookie(scope);

  appendAuthAudit("login.success", { ipKey: keys.ipKey, detail: `scope=${scope}` });

  return NextResponse.json({
    ok: true,
    mustChangePassword: scope === "setup",
    redirectTo:
      scope === "setup"
        ? "/setup/password-change"
        : sanitizeRedirectPath(typeof body.next === "string" ? body.next : null),
  });
}
