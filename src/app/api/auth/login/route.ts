import { NextResponse } from "next/server";

import {
  isAdminPasswordConfigured,
  sanitizeRedirectPath,
  setupAdminPassword,
  verifyAdminPassword,
} from "@/lib/auth";
import { setServerSessionCookie } from "@/lib/session";

export async function POST(request: Request) {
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
      setupAdminPassword(password);
    } catch (error) {
      const message = error instanceof Error ? error.message : "配置管理员密码失败。";
      return NextResponse.json({ ok: false, error: message }, { status: 400 });
    }

    await setServerSessionCookie();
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

  if (!verifyAdminPassword(password)) {
    return NextResponse.json({ ok: false, error: "管理员密码错误，请重试。" }, { status: 401 });
  }

  await setServerSessionCookie();
  return NextResponse.json({ ok: true, mode: "login", redirectTo });
}
