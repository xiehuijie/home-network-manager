import { NextResponse } from "next/server";

import { guardSession, resolveRouter } from "@/lib/router/http";
import { routerMonitor } from "@/lib/router/monitor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

/** 单台路由器状态刷新。 */
export async function POST(_request: Request, context: RouteContext) {
  const denied = await guardSession();
  if (denied) return denied;
  const { id } = await context.params;

  const resolved = resolveRouter(id);
  if (!resolved.ok) return resolved.response;

  const status = await routerMonitor.refreshRouter(id);
  return NextResponse.json({ ok: true, status });
}
