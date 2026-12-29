import { NextResponse } from "next/server";

import {
  assertStaticRouteInput,
  guardSession,
  parseBool,
  parseStaticRouteInput,
  readJsonBody,
  resolveRouter,
  toErrorResponse,
} from "@/lib/router/http";
import { deleteStaticRoute, toggleStaticRoute, updateStaticRoute } from "@/lib/router/ikuai-client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string; routeId: string }> };

export async function PUT(request: Request, context: RouteContext) {
  const denied = await guardSession();
  if (denied) return denied;
  const { id, routeId } = await context.params;
  const resolved = resolveRouter(id);
  if (!resolved.ok) return resolved.response;
  const body = await readJsonBody(request);
  if (!body) return NextResponse.json({ ok: false, error: "请求体格式无效。" }, { status: 400 });
  try {
    const input = parseStaticRouteInput(body);
    assertStaticRouteInput(input);
    const result = await updateStaticRoute(
      { baseUrl: resolved.record.baseUrl, token: resolved.record.token },
      routeId,
      input,
    );
    return NextResponse.json({ ok: true, result });
  } catch (error) {
    return toErrorResponse(error, "更新静态路由失败。");
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  const denied = await guardSession();
  if (denied) return denied;
  const { id, routeId } = await context.params;
  const resolved = resolveRouter(id);
  if (!resolved.ok) return resolved.response;
  const body = await readJsonBody(request);
  if (!body) return NextResponse.json({ ok: false, error: "请求体格式无效。" }, { status: 400 });
  try {
    const result = await toggleStaticRoute(
      { baseUrl: resolved.record.baseUrl, token: resolved.record.token },
      routeId,
      parseBool(body.enabled, true),
    );
    return NextResponse.json({ ok: true, result });
  } catch (error) {
    return toErrorResponse(error, "切换静态路由状态失败。");
  }
}

export async function DELETE(_request: Request, context: RouteContext) {
  const denied = await guardSession();
  if (denied) return denied;
  const { id, routeId } = await context.params;
  const resolved = resolveRouter(id);
  if (!resolved.ok) return resolved.response;
  try {
    const result = await deleteStaticRoute(
      { baseUrl: resolved.record.baseUrl, token: resolved.record.token },
      routeId,
    );
    return NextResponse.json({ ok: true, result });
  } catch (error) {
    return toErrorResponse(error, "删除静态路由失败。");
  }
}
