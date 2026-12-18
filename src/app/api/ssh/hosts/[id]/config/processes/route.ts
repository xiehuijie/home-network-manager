import { NextResponse } from "next/server";

import { getHostTaskManagerSnapshot, killHostProcess } from "@/lib/host-config/processes";
import { getSshHostRecord } from "@/lib/ssh/store";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!getSshHostRecord(id)) {
    return NextResponse.json({ ok: false, error: "未找到指定主机。" }, { status: 404 });
  }
  try {
    const snapshot = await getHostTaskManagerSnapshot(id);
    return NextResponse.json({ ok: true, snapshot });
  } catch (error) {
    const message = error instanceof Error ? error.message : "读取任务管理器信息失败。";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

export async function POST(request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!getSshHostRecord(id)) {
    return NextResponse.json({ ok: false, error: "未找到指定主机。" }, { status: 404 });
  }
  try {
    const body = (await request.json().catch(() => null)) as {
      pid?: number;
      signal?: "TERM" | "KILL";
    } | null;
    if (!body || typeof body.pid !== "number") {
      return NextResponse.json({ ok: false, error: "缺少有效的进程 PID。" }, { status: 400 });
    }
    await killHostProcess(id, body.pid, body.signal === "KILL" ? "KILL" : "TERM");
    return NextResponse.json({ ok: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "终止进程失败。";
    return NextResponse.json({ ok: false, error: message }, { status: 400 });
  }
}
