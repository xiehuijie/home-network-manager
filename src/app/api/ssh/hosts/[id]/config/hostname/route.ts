import { NextResponse } from "next/server";

import { getHostHostnameInfo, updateHostHostname } from "@/lib/host-config/hostname";
import type { UpdateHostnameInput } from "@/lib/host-config/types";
import { getSshHostRecord } from "@/lib/ssh/store";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!getSshHostRecord(id)) {
    return NextResponse.json({ ok: false, error: "未找到指定主机。" }, { status: 404 });
  }
  try {
    const info = await getHostHostnameInfo(id);
    return NextResponse.json({ ok: true, info });
  } catch (error) {
    const message = error instanceof Error ? error.message : "读取主机名信息失败。";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

export async function PUT(request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!getSshHostRecord(id)) {
    return NextResponse.json({ ok: false, error: "未找到指定主机。" }, { status: 404 });
  }
  try {
    const body = (await request.json().catch(() => null)) as UpdateHostnameInput | null;
    if (!body || typeof body.hostname !== "string") {
      return NextResponse.json({ ok: false, error: "缺少有效的主机名参数。" }, { status: 400 });
    }
    const info = await updateHostHostname(id, body);
    return NextResponse.json({ ok: true, info });
  } catch (error) {
    const message = error instanceof Error ? error.message : "修改主机名失败。";
    return NextResponse.json({ ok: false, error: message }, { status: 400 });
  }
}
