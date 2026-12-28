import { NextResponse } from "next/server";

import { getHostHostsFile, updateHostHostsFile } from "@/lib/host-config/hosts-file";
import type { UpdateHostsFileInput } from "@/lib/host-config/types";
import { getSshHostRecord } from "@/lib/ssh/store";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!getSshHostRecord(id)) {
    return NextResponse.json({ ok: false, error: "未找到指定主机。" }, { status: 404 });
  }
  try {
    const snapshot = await getHostHostsFile(id);
    return NextResponse.json({ ok: true, snapshot });
  } catch (error) {
    const message = error instanceof Error ? error.message : "读取 /etc/hosts 失败。";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

export async function PUT(request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!getSshHostRecord(id)) {
    return NextResponse.json({ ok: false, error: "未找到指定主机。" }, { status: 404 });
  }
  try {
    const body = (await request.json().catch(() => null)) as UpdateHostsFileInput | null;
    if (!body || (body.mode !== "structured" && body.mode !== "raw")) {
      return NextResponse.json({ ok: false, error: "无效的 Hosts 更新模式。" }, { status: 400 });
    }
    const snapshot = await updateHostHostsFile(id, body);
    return NextResponse.json({ ok: true, snapshot });
  } catch (error) {
    const message = error instanceof Error ? error.message : "更新 /etc/hosts 失败。";
    return NextResponse.json({ ok: false, error: message }, { status: 400 });
  }
}
