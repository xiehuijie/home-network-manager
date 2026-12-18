import { NextResponse } from "next/server";

import { addHostRoute, deleteHostRoute, listHostRoutes } from "@/lib/host-config/routes";
import type { AddHostRouteInput, DeleteHostRouteInput } from "@/lib/host-config/types";
import { getSshHostRecord } from "@/lib/ssh/store";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!getSshHostRecord(id)) {
    return NextResponse.json({ ok: false, error: "未找到指定主机。" }, { status: 404 });
  }
  try {
    const routes = await listHostRoutes(id);
    return NextResponse.json({ ok: true, routes });
  } catch (error) {
    const message = error instanceof Error ? error.message : "读取路由表失败。";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

export async function POST(request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!getSshHostRecord(id)) {
    return NextResponse.json({ ok: false, error: "未找到指定主机。" }, { status: 404 });
  }
  try {
    const body = (await request.json().catch(() => null)) as AddHostRouteInput | null;
    if (!body || typeof body.destination !== "string") {
      return NextResponse.json({ ok: false, error: "缺少目标网段参数。" }, { status: 400 });
    }
    const routes = await addHostRoute(id, body);
    return NextResponse.json({ ok: true, routes });
  } catch (error) {
    const message = error instanceof Error ? error.message : "新增路由失败。";
    return NextResponse.json({ ok: false, error: message }, { status: 400 });
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!getSshHostRecord(id)) {
    return NextResponse.json({ ok: false, error: "未找到指定主机。" }, { status: 404 });
  }
  try {
    const body = (await request.json().catch(() => null)) as DeleteHostRouteInput | null;
    if (!body || typeof body.destination !== "string") {
      return NextResponse.json({ ok: false, error: "缺少待删除路由的目标网段。" }, { status: 400 });
    }
    const routes = await deleteHostRoute(id, body);
    return NextResponse.json({ ok: true, routes });
  } catch (error) {
    const message = error instanceof Error ? error.message : "删除路由失败。";
    return NextResponse.json({ ok: false, error: message }, { status: 400 });
  }
}
