import { NextResponse } from "next/server";

import { AuthError, getAuthPasswordStatus, updateAdminPassword } from "@/lib/auth";
import { resolveBucketKeys } from "@/lib/net/client-ip";
import { appendAuthAudit } from "@/lib/security/audit";
import { getRateLimiter } from "@/lib/security/rate-limit";
import { getApiSession, setServerSessionCookie } from "@/lib/session";

/**
 * 账号安全设置端点。
 * 会话校验刻意放在 handler 内：proxy 守卫不是唯一入口，且本路由曾是全仓唯一
 * handler 内不校验会话的接口（v1 审计问题 #10）。
 */

function unauthorized() {
  return NextResponse.json(
    { ok: false, error: "未授权访问，请先完成管理员登录。" },
    { status: 401 },
  );
}

export async function GET() {
  // GET 也要求有效会话（full 或 setup 均可读取自身密码配置状态）
  const session = await getApiSession();
  if (!session) {
    return unauthorized();
  }

  return NextResponse.json({
    ok: true,
    status: getAuthPasswordStatus(),
  });
}

export async function POST(request: Request) {
  const session = await getApiSession();
  if (!session) {
    return unauthorized();
  }

  // setup 作用域同样放行：首登强制改密流程正是通过本端点完成的
  const keys = resolveBucketKeys(request.headers);
  const limiter = getRateLimiter();
  const ipBucketKey = keys.ipKey ?? keys.sharedKey;
  const verdict = limiter.check("securityIp", ipBucketKey);
  if (!verdict.allowed) {
    appendAuthAudit("password.change", {
      ipKey: keys.ipKey,
      outcome: "deny",
      dedupeKey: keys.sharedKey,
      detail: `rate limit retryAfterSeconds=${verdict.retryAfterSeconds}`,
    });
    return NextResponse.json(
      {
        ok: false,
        code: "rate_limited",
        error: `修改密码尝试次数过多，请在 ${verdict.retryAfterSeconds} 秒后重试。`,
        retryAfterSeconds: verdict.retryAfterSeconds,
      },
      {
        status: 429,
        headers: { "Retry-After": String(verdict.retryAfterSeconds) },
      },
    );
  }

  let body: {
    currentPassword?: unknown;
    newPassword?: unknown;
    confirmPassword?: unknown;
  };
  try {
    body = (await request.json()) as {
      currentPassword?: unknown;
      newPassword?: unknown;
      confirmPassword?: unknown;
    };
  } catch {
    return NextResponse.json({ ok: false, error: "请求体格式无效。" }, { status: 400 });
  }

  const currentPassword = typeof body.currentPassword === "string" ? body.currentPassword : "";
  const newPassword = typeof body.newPassword === "string" ? body.newPassword : "";
  const confirmPassword =
    typeof body.confirmPassword === "string" ? body.confirmPassword : undefined;

  if (!currentPassword) {
    return NextResponse.json({ ok: false, error: "请输入当前管理员密码。" }, { status: 400 });
  }

  if (!newPassword) {
    return NextResponse.json({ ok: false, error: "请输入新的管理员密码。" }, { status: 400 });
  }

  if (confirmPassword !== undefined && newPassword !== confirmPassword) {
    return NextResponse.json({ ok: false, error: "两次输入的新密码不一致。" }, { status: 400 });
  }

  try {
    const status = await updateAdminPassword(currentPassword, newPassword);
    // 密码更新后立即刷新当前浏览器的会话 Cookie（改密会轮换 sessionVersion 使其他设备旧会话全部失效）
    await setServerSessionCookie("full");
    appendAuthAudit("password.change", { ipKey: keys.ipKey });
    return NextResponse.json({ ok: true, status, redirectTo: "/dashboard" });
  } catch (error) {
    // AuthError 自带权威状态码，替代此前按中文文案 includes 反推状态码的脆弱写法
    if (error instanceof AuthError && error.status === 401) {
      // 当前密码错误同时计入 IP 桶与共享桶：本端点同样触发 scrypt
      limiter.recordFailure("securityIp", ipBucketKey);
      limiter.recordFailure("securityShared", keys.sharedKey);
    }
    const message =
      error instanceof AuthError
        ? error.message
        : error instanceof Error
          ? error.message
          : "修改管理员密码失败。";
    const statusCode = error instanceof AuthError ? error.status : 400;
    return NextResponse.json({ ok: false, error: message }, { status: statusCode });
  }
}
