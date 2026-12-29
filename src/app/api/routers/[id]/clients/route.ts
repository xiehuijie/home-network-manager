import { NextResponse } from "next/server";

import { guardSession, resolveRouter, toErrorResponse } from "@/lib/router/http";
import { listOnlineClients } from "@/lib/router/ikuai-client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: RouteContext) {
  const denied = await guardSession();
  if (denied) return denied;
  const { id } = await context.params;
  const resolved = resolveRouter(id);
  if (!resolved.ok) return resolved.response;
  try {
    const result = await listOnlineClients({
      baseUrl: resolved.record.baseUrl,
      token: resolved.record.token,
    });
    return NextResponse.json({ ok: true, clients: result.items, total: result.total });
  } catch (error) {
    return toErrorResponse(error, "读取在线终端失败。");
  }
}
