import { NextResponse } from "next/server";

import { guardSession, resolveRouter, toErrorResponse } from "@/lib/router/http";
import { kickClient, targetOf } from "@/lib/router/ikuai-client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string; sessionId: string }> };

export async function POST(_request: Request, context: RouteContext) {
  const denied = await guardSession();
  if (denied) return denied;
  const { id, sessionId } = await context.params;
  const resolved = resolveRouter(id);
  if (!resolved.ok) return resolved.response;
  try {
    const result = await kickClient(targetOf(resolved.record), decodeURIComponent(sessionId));
    return NextResponse.json({ ok: true, result });
  } catch (error) {
    return toErrorResponse(error, "踢下线失败。");
  }
}
