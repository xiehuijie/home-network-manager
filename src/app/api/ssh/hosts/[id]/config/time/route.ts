import { NextResponse } from "next/server";

import { getHostTimeInfo, updateHostTime } from "@/lib/host-config/time";
import type { UpdateHostTimeInput } from "@/lib/host-config/types";
import { getSshHostRecord } from "@/lib/ssh/store";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!getSshHostRecord(id)) {
    return NextResponse.json({ ok: false, error: "未找到指定主机。" }, { status: 404 });
  }
  try {
    const info = await getHostTimeInfo(id);
    return NextResponse.json({ ok: true, info });
  } catch (error) {
    const message = error instanceof Error ? error.message : "读取时间配置失败。";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

export async function PUT(request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!getSshHostRecord(id)) {
    return NextResponse.json({ ok: false, error: "未找到指定主机。" }, { status: 404 });
  }
  try {
    const body = (await request.json().catch(() => null)) as UpdateHostTimeInput | null;
    if (!body || typeof body !== "object") {
      return NextResponse.json({ ok: false, error: "请求体格式无效。" }, { status: 400 });
    }
    const info = await updateHostTime(id, body);
    return NextResponse.json({ ok: true, info });
  } catch (error) {
    const message = error instanceof Error ? error.message : "更新时间配置失败。";
    return NextResponse.json({ ok: false, error: message }, { status: 400 });
  }
}
