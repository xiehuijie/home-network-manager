import { NextResponse } from "next/server";

import {
  AuthError,
  getMfaStatus,
  isAdminPasswordConfigured,
  isMfaBypassActive,
  sanitizeRedirectPath,
  setupAdminPassword,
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

  let body: {
    mode?: unknown;
    password?: unknown;
    confirmPassword?: unknown;
    next?: unknown;
  };
  try {
    body = (await request.json()) as {
      mode?: unknown;
      password?: unknown;
      confirmPassword?: unknown;
      next?: unknown;
    };
  } catch {
    return NextResponse.json({ ok: false, error: "请求体格式无效。" }, { status: 400 });
  }

  const requestedMode = body.mode === "setup" || body.mode === "login" ? body.mode : undefined;
  const password = typeof body.password === "string" ? body.password : "";
  const confirmPassword =
    typeof body.confirmPassword === "string" ? body.confirmPassword : undefined;
  const redirectTo = sanitizeRedirectPath(typeof body.next === "string" ? body.next : null);

  const configured = isAdminPasswordConfigured();

  // 尚未配置过密码：执行首次配置密码并登录
  if (!configured) {
    if (requestedMode === "login") {
      return NextResponse.json(
        { ok: false, error: "系统尚未配置管理员密码，请刷新页面完成初始化设置。" },
        { status: 409 },
      );
    }

    if (!password) {
      return NextResponse.json({ ok: false, error: "请设置管理员密码。" }, { status: 400 });
    }

    if (confirmPassword !== undefined && password !== confirmPassword) {
      return NextResponse.json({ ok: false, error: "两次输入的密码不一致。" }, { status: 400 });
    }

    try {
      await setupAdminPassword(password);
    } catch (error) {
      appendAuthAudit("setup.fail", { ipKey: keys.ipKey, detail: errorMessage(error) });
      return NextResponse.json(
        { ok: false, error: errorMessage(error) },
        { status: error instanceof AuthError ? error.status : 400 },
      );
    }

    limiter.clearAuthFailure(keys);
    await setServerSessionCookie();
    appendAuthAudit("setup.success", { ipKey: keys.ipKey });
    return NextResponse.json({ ok: true, mode: "setup", redirectTo });
  }

  // 已配置过密码：禁止再次通过 setup 覆盖
  if (requestedMode === "setup") {
    return NextResponse.json(
      { ok: false, error: "管理员密码已完成配置，请刷新页面后直接登录。" },
      { status: 409 },
    );
  }

  if (!password) {
    return NextResponse.json({ ok: false, error: "请输入管理员密码。" }, { status: 400 });
  }

  if (!(await verifyAdminPassword(password))) {
    limiter.consumeAuthFailure(keys);
    appendAuthAudit("login.fail", { ipKey: keys.ipKey, detail: "incorrect password" });
    return NextResponse.json({ ok: false, error: "管理员密码错误，请重试。" }, { status: 401 });
  }

  const mfa = getMfaStatus();
  if (mfa.enabled && !isMfaBypassActive()) {
    // 口令只是第一因素：此分支绝不写会话 Cookie，必须再过一步 TOTP/恢复码
    const challenge = issueMfaChallenge(redirectTo);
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
      mode: "login",
      mfaRequired: true,
      challenge: challenge.token,
      expiresIn: MFA_CHALLENGE_TTL_SECONDS,
    });
  }

  if (mfa.enabled) {
    // 逃生舱（DATA_DIR/MFA_DISABLED）被使用必须留下审计痕迹
    appendAuthAudit("mfa.bypassed", {
      ipKey: keys.ipKey,
      dedupeKey: keys.sharedKey,
      detail: "MFA_DISABLED escape file present",
    });
  }

  limiter.clearAuthFailure(keys);
  await setServerSessionCookie();
  appendAuthAudit("login.success", { ipKey: keys.ipKey });

  return NextResponse.json({ ok: true, mode: "login", redirectTo });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "配置管理员密码失败。";
}
