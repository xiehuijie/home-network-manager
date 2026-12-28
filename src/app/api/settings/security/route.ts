import { NextResponse } from "next/server";

import { getAuthPasswordStatus, updateAdminPassword } from "@/lib/auth";
import { setServerSessionCookie } from "@/lib/session";

export async function GET() {
  return NextResponse.json({
    ok: true,
    status: getAuthPasswordStatus(),
  });
}

export async function POST(request: Request) {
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
    // 密码更新后立即刷新当前浏览器的会话 Cookie，避免当前操作者被踢出，同时其他设备旧会话全部失效
    await setServerSessionCookie();
    return NextResponse.json({ ok: true, status });
  } catch (error) {
    const message = error instanceof Error ? error.message : "修改管理员密码失败。";
    const statusCode = message.includes("当前密码不正确") ? 401 : 400;
    return NextResponse.json({ ok: false, error: message }, { status: statusCode });
  }
}
