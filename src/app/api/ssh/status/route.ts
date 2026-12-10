import { NextResponse } from "next/server";

import { getServerSession } from "@/lib/session";
import { sshHostMonitor } from "@/lib/ssh/monitor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 获取全部主机的当前在线状态与系统信息（含历史快照），同时确保后台保活巡检已启动。
 */
export async function GET() {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  const statuses = sshHostMonitor.getStatusesSnapshot();
  return NextResponse.json({ ok: true, statuses });
}

/**
 * 手动触发一次全量刷新：复用长连接或重连采集每一台主机的最新系统信息。
 */
export async function POST(request: Request) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  let forceReconnect = false;
  try {
    const body = (await request.json().catch(() => null)) as { forceReconnect?: unknown } | null;
    forceReconnect = body?.forceReconnect === true;
  } catch {
    // ignore
  }

  const statuses = await sshHostMonitor.refreshAllHosts(forceReconnect);
  return NextResponse.json({ ok: true, statuses });
}
