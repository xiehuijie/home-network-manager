import { NextResponse } from "next/server";

import { guardSession } from "@/lib/router/http";
import { routerMonitor } from "@/lib/router/monitor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 全部路由器运行状态快照（同步读缓存）。 */
export async function GET() {
  const denied = await guardSession();
  if (denied) return denied;
  return NextResponse.json({ ok: true, statuses: routerMonitor.getStatusesSnapshot() });
}

/** 触发全量刷新。 */
export async function POST() {
  const denied = await guardSession();
  if (denied) return denied;
  const statuses = await routerMonitor.refreshAllRouters();
  return NextResponse.json({ ok: true, statuses });
}
