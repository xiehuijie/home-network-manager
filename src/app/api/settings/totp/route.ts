import { NextResponse } from "next/server";

import { AuthError, disableMfa, enableMfa, getMfaStatus, type SessionPayload } from "@/lib/auth";
import { resolveBucketKeys } from "@/lib/net/client-ip";
import { appendAuthAudit } from "@/lib/security/audit";
import { createTotpSetup, generateRecoveryCodes } from "@/lib/security/totp";
import { getRateLimiter } from "@/lib/security/rate-limit";
import { getApiSession, setServerSessionCookie } from "@/lib/session";

/**
 * 两步验证（TOTP）管理端点：仅限已登录且会话作用域为 full 的管理员。
 * setup 只生成待确认的 secret/QR（不落盘）；enable 验证确认码后写入并签发一次性恢复码；
 * disable 要求「当前密码 + 有效动态码或恢复码」双因子，防止仅凭口令关掉 2FA。
 * 注意：enable/disable 都会轮换 sessionVersion，成功后需为当前浏览器重签 Cookie。
 */

const RECOVERY_CODE_COUNT = 10;

function unauthorized() {
  return NextResponse.json(
    { ok: false, error: "未授权访问，请先完成管理员登录。" },
    { status: 401 },
  );
}

type SessionGuard =
  | { response: NextResponse; session: null }
  | { response: null; session: SessionPayload };

async function requireFullSession(): Promise<SessionGuard> {
  const session = await getApiSession();
  if (!session) {
    return { response: unauthorized(), session: null };
  }
  // setup 作用域（尚未改密）不允许动 2FA：先完成强制改密
  if ((session.scope ?? "full") !== "full") {
    return {
      response: NextResponse.json(
        {
          ok: false,
          code: "must_change_password",
          error: "请先完成管理员密码修改，再管理两步验证。",
        },
        { status: 403 },
      ),
      session: null,
    };
  }
  return { response: null, session };
}

export async function GET() {
  const guard = await requireFullSession();
  if (guard.response) {
    return guard.response;
  }
  return NextResponse.json({ ok: true, status: getMfaStatus() });
}

export async function POST(request: Request) {
  const guard = await requireFullSession();
  if (guard.response) {
    return guard.response;
  }

  const keys = resolveBucketKeys(request.headers);
  const limiter = getRateLimiter();
  const ipBucketKey = keys.ipKey ?? keys.sharedKey;
  const verdict = limiter.check("securityIp", ipBucketKey);
  if (!verdict.allowed) {
    appendAuthAudit("mfa.blocked", {
      ipKey: keys.ipKey,
      dedupeKey: keys.sharedKey,
      detail: `totp rate limit retryAfterSeconds=${verdict.retryAfterSeconds}`,
    });
    return NextResponse.json(
      {
        ok: false,
        code: "rate_limited",
        error: `两步验证操作次数过多，请在 ${verdict.retryAfterSeconds} 秒后重试。`,
        retryAfterSeconds: verdict.retryAfterSeconds,
      },
      {
        status: 429,
        headers: { "Retry-After": String(verdict.retryAfterSeconds) },
      },
    );
  }

  let body: {
    action?: unknown;
    secret?: unknown;
    code?: unknown;
    password?: unknown;
    recoveryCode?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, error: "请求体格式无效。" }, { status: 400 });
  }

  const action = typeof body.action === "string" ? body.action : "";
  const str = (value: unknown): string => (typeof value === "string" ? value : "");

  try {
    if (action === "setup") {
      const setup = await createTotpSetup("admin");
      return NextResponse.json({ ok: true, ...setup });
    }

    if (action === "enable") {
      const secret = str(body.secret);
      const code = str(body.code);
      if (!secret || !code) {
        return NextResponse.json(
          { ok: false, error: "请提供验证器密钥与 6 位确认码。" },
          { status: 400 },
        );
      }
      const result = await enableMfa(secret, code, generateRecoveryCodes(RECOVERY_CODE_COUNT));
      appendAuthAudit("mfa.setup", { ipKey: keys.ipKey });
      // enableMfa 轮换 sessionVersion 使其他设备会话失效；为当前浏览器重签完整作用域 Cookie
      await setServerSessionCookie("full");
      return NextResponse.json({ ok: true, recoveryCodes: result.recoveryCodes });
    }

    if (action === "disable") {
      const password = str(body.password);
      const code = str(body.code) || undefined;
      const recoveryCode = str(body.recoveryCode) || undefined;
      if (!password || (!code && !recoveryCode)) {
        return NextResponse.json(
          { ok: false, error: "关闭两步验证需要当前密码，并附有效的动态码或恢复码。" },
          { status: 400 },
        );
      }
      await disableMfa({ password, code, recoveryCode });
      appendAuthAudit("mfa.disable", { ipKey: keys.ipKey });
      await setServerSessionCookie("full");
      return NextResponse.json({ ok: true, status: getMfaStatus() });
    }

    return NextResponse.json({ ok: false, error: "不支持的操作类型。" }, { status: 400 });
  } catch (error) {
    if (error instanceof AuthError && error.status === 401) {
      // 口令/验证码错误计入双桶：与强制改密一致的兜底策略
      limiter.recordFailure("securityIp", ipBucketKey);
      limiter.recordFailure("securityShared", keys.sharedKey);
    }
    const message =
      error instanceof AuthError || error instanceof Error ? error.message : "两步验证操作失败。";
    const statusCode = error instanceof AuthError ? error.status : 400;
    return NextResponse.json({ ok: false, error: message }, { status: statusCode });
  }
}
