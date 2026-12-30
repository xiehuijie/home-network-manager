import { NextResponse } from "next/server";

import { guardSession, probeConnection, readJsonBody } from "@/lib/router/http";

export const runtime = "nodejs";

/** 测试尚未保存的路由器连接配置（表单内联「测试连接」）。 */
export async function POST(request: Request) {
  const denied = await guardSession();
  if (denied) return denied;

  const body = await readJsonBody(request);
  if (!body) {
    return NextResponse.json({ ok: false, error: "请求体格式无效。" }, { status: 400 });
  }

  const baseUrl = typeof body.baseUrl === "string" ? body.baseUrl.trim().replace(/\/+$/, "") : "";
  const username = typeof body.username === "string" ? body.username.trim() : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (!baseUrl || !username || !password) {
    return NextResponse.json(
      { ok: false, error: "请先填写管理地址、登录用户名与密码后再测试连接。" },
      { status: 400 },
    );
  }

  const result = await probeConnection({ baseUrl, username, password });
  return NextResponse.json(result);
}
