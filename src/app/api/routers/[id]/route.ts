import { NextResponse } from "next/server";

import { guardSession, readJsonBody, toErrorResponse } from "@/lib/router/http";
import { routerMonitor } from "@/lib/router/monitor";
import { deleteRouter, getRouterPublic, updateRouter } from "@/lib/router/store";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: RouteContext) {
  const denied = await guardSession();
  if (denied) return denied;
  const { id } = await context.params;
  const router = getRouterPublic(id);
  if (!router) {
    return NextResponse.json({ ok: false, error: "未找到该路由器配置。" }, { status: 404 });
  }
  return NextResponse.json({ ok: true, router });
}

export async function PATCH(request: Request, context: RouteContext) {
  const denied = await guardSession();
  if (denied) return denied;
  const { id } = await context.params;

  const body = await readJsonBody(request);
  if (!body) {
    return NextResponse.json({ ok: false, error: "请求体格式无效。" }, { status: 400 });
  }

  const patch: Parameters<typeof updateRouter>[1] = {};
  if (typeof body.name === "string") patch.name = body.name;
  if (typeof body.baseUrl === "string") patch.baseUrl = body.baseUrl;
  if (typeof body.username === "string") patch.username = body.username;
  if (typeof body.password === "string") patch.password = body.password;
  if (Array.isArray(body.tags)) {
    patch.tags = body.tags.filter((item): item is string => typeof item === "string");
  }
  if (typeof body.description === "string") patch.description = body.description;

  try {
    const updated = updateRouter(id, patch);
    if (!updated) {
      return NextResponse.json({ ok: false, error: "未找到该路由器配置。" }, { status: 404 });
    }
    routerMonitor.handleRouterConfigChanged(id);
    return NextResponse.json({ ok: true, router: updated });
  } catch (error) {
    return toErrorResponse(error, "路由器配置参数无效。");
  }
}

export async function DELETE(_request: Request, context: RouteContext) {
  const denied = await guardSession();
  if (denied) return denied;
  const { id } = await context.params;

  const deleted = deleteRouter(id);
  if (!deleted) {
    return NextResponse.json({ ok: false, error: "未找到该路由器配置。" }, { status: 404 });
  }
  routerMonitor.handleRouterDeleted(id);
  return NextResponse.json({ ok: true });
}
