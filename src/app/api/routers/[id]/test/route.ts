import { NextResponse } from "next/server";

import { guardSession, probeConnection, resolveRouter } from "@/lib/router/http";
import { targetOf } from "@/lib/router/ikuai-client";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

/** 测试已保存的路由器连接。 */
export async function POST(_request: Request, context: RouteContext) {
  const denied = await guardSession();
  if (denied) return denied;
  const { id } = await context.params;

  const resolved = resolveRouter(id);
  if (!resolved.ok) return resolved.response;

  const result = await probeConnection(targetOf(resolved.record));
  return NextResponse.json(result);
}
