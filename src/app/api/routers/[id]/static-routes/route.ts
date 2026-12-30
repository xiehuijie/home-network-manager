import { NextResponse } from "next/server";

import {
  assertStaticRouteInput,
  guardSession,
  parseStaticRouteInput,
  readJsonBody,
  resolveRouter,
  toErrorResponse,
} from "@/lib/router/http";
import { createStaticRoute, listStaticRoutes, targetOf } from "@/lib/router/ikuai-client";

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
    const result = await listStaticRoutes(targetOf(resolved.record));
    return NextResponse.json({ ok: true, routes: result.items, total: result.total });
  } catch (error) {
    return toErrorResponse(error, "读取静态路由失败。");
  }
}

export async function POST(request: Request, context: RouteContext) {
  const denied = await guardSession();
  if (denied) return denied;
  const { id } = await context.params;
  const resolved = resolveRouter(id);
  if (!resolved.ok) return resolved.response;
  const body = await readJsonBody(request);
  if (!body) return NextResponse.json({ ok: false, error: "请求体格式无效。" }, { status: 400 });
  try {
    const input = parseStaticRouteInput(body);
    assertStaticRouteInput(input);
    const result = await createStaticRoute(targetOf(resolved.record), input);
    return NextResponse.json({ ok: true, result });
  } catch (error) {
    return toErrorResponse(error, "创建静态路由失败。");
  }
}
