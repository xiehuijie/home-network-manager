import { NextResponse } from "next/server";

import { getServerSession } from "@/lib/session";
import { sshHostMonitor } from "@/lib/ssh/monitor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ id: string }>;
};

/**
 * 单独刷新指定主机的在线状态与系统信息（复用保活长连接或自动重连）。
 */
export async function POST(request: Request, context: RouteContext) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  const { id } = await context.params;
  let forceReconnect = false;
  try {
    const body = (await request.json().catch(() => null)) as { forceReconnect?: unknown } | null;
    forceReconnect = body?.forceReconnect === true;
  } catch {
    // ignore
  }

  const status = await sshHostMonitor.refreshHost(id, forceReconnect);
  if (!status) {
    return NextResponse.json({ ok: false, error: "未找到该主机配置。" }, { status: 404 });
  }

  return NextResponse.json({ ok: true, status });
}
