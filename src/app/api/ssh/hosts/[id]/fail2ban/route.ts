import { NextResponse } from "next/server";

import {
  banFail2banIp,
  getFail2banSnapshot,
  reloadFail2ban,
  saveFail2banConfig,
  unbanFail2banIp,
} from "@/lib/fail2ban/service";
import type { SaveFail2banConfigInput } from "@/lib/fail2ban/types";
import { getSshHostRecord } from "@/lib/ssh/store";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!getSshHostRecord(id)) {
    return NextResponse.json({ ok: false, error: "未找到指定主机。" }, { status: 404 });
  }
  try {
    const snapshot = await getFail2banSnapshot(id);
    return NextResponse.json({ ok: true, snapshot });
  } catch (error) {
    const message = error instanceof Error ? error.message : "读取 Fail2ban 状态失败。";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

export async function POST(request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!getSshHostRecord(id)) {
    return NextResponse.json({ ok: false, error: "未找到指定主机。" }, { status: 404 });
  }
  try {
    const body = (await request.json().catch(() => null)) as
      | { action: "ban"; jail: string; ip: string }
      | { action: "unban"; jail?: string; ip: string }
      | { action: "reload" }
      | null;

    if (!body || !("action" in body)) {
      return NextResponse.json({ ok: false, error: "缺少操作类型。" }, { status: 400 });
    }

    if (body.action === "ban") {
      const snapshot = await banFail2banIp(id, body.jail, body.ip);
      return NextResponse.json({ ok: true, snapshot });
    }
    if (body.action === "unban") {
      const snapshot = await unbanFail2banIp(id, body.jail, body.ip);
      return NextResponse.json({ ok: true, snapshot });
    }
    if (body.action === "reload") {
      const snapshot = await reloadFail2ban(id);
      return NextResponse.json({ ok: true, snapshot });
    }

    return NextResponse.json({ ok: false, error: "不支持的操作类型。" }, { status: 400 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "执行 Fail2ban 操作失败。";
    return NextResponse.json({ ok: false, error: message }, { status: 400 });
  }
}

export async function PUT(request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!getSshHostRecord(id)) {
    return NextResponse.json({ ok: false, error: "未找到指定主机。" }, { status: 404 });
  }
  try {
    const body = (await request.json().catch(() => null)) as SaveFail2banConfigInput | null;
    if (!body || !Array.isArray(body.ignoreIps) || !Array.isArray(body.jails)) {
      return NextResponse.json({ ok: false, error: "配置参数格式无效。" }, { status: 400 });
    }
    const snapshot = await saveFail2banConfig(id, body);
    return NextResponse.json({ ok: true, snapshot });
  } catch (error) {
    const message = error instanceof Error ? error.message : "保存 Fail2ban 配置失败。";
    return NextResponse.json({ ok: false, error: message }, { status: 400 });
  }
}
