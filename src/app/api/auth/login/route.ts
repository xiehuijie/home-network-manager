import { NextResponse } from "next/server";

import { getAdminPassword, sanitizeRedirectPath, verifyAdminPassword } from "@/lib/auth";
import { setServerSessionCookie } from "@/lib/session";

export async function POST(request: Request) {
  const configuredPassword = getAdminPassword();
  if (!configuredPassword) {
    return NextResponse.json(
      {
        ok: false,
        error: "服务端未配置环境变量 ADMIN_PASSWORD，请检查环境变量设置后重试。",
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

  if (!verifyAdminPassword(password)) {
    return NextResponse.json({ ok: false, error: "管理员密码错误，请重试。" }, { status: 401 });
  }

  await setServerSessionCookie();

  const redirectTo = sanitizeRedirectPath(typeof body.next === "string" ? body.next : null);
  return NextResponse.json({ ok: true, redirectTo });
}
