import { NextResponse } from "next/server";

import {
  assertDhcpStaticInput,
  guardSession,
  parseBool,
  parseDhcpStaticInput,
  readJsonBody,
  resolveRouter,
  toErrorResponse,
} from "@/lib/router/http";
import { deleteDhcpStatic, toggleDhcpStatic, updateDhcpStatic } from "@/lib/router/ikuai-client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string; bindingId: string }> };

export async function PUT(request: Request, context: RouteContext) {
  const denied = await guardSession();
  if (denied) return denied;
  const { id, bindingId } = await context.params;
  const resolved = resolveRouter(id);
  if (!resolved.ok) return resolved.response;
  const body = await readJsonBody(request);
  if (!body) return NextResponse.json({ ok: false, error: "请求体格式无效。" }, { status: 400 });
  try {
    const input = parseDhcpStaticInput(body);
    assertDhcpStaticInput(input);
    const result = await updateDhcpStatic(
      { baseUrl: resolved.record.baseUrl, token: resolved.record.token },
      bindingId,
      input,
    );
    return NextResponse.json({ ok: true, result });
  } catch (error) {
    return toErrorResponse(error, "更新 DHCP 静态绑定失败。");
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  const denied = await guardSession();
  if (denied) return denied;
  const { id, bindingId } = await context.params;
  const resolved = resolveRouter(id);
  if (!resolved.ok) return resolved.response;
  const body = await readJsonBody(request);
  if (!body) return NextResponse.json({ ok: false, error: "请求体格式无效。" }, { status: 400 });
  try {
    const result = await toggleDhcpStatic(
      { baseUrl: resolved.record.baseUrl, token: resolved.record.token },
      bindingId,
      parseBool(body.enabled, true),
    );
    return NextResponse.json({ ok: true, result });
  } catch (error) {
    return toErrorResponse(error, "切换 DHCP 静态绑定状态失败。");
  }
}

export async function DELETE(_request: Request, context: RouteContext) {
  const denied = await guardSession();
  if (denied) return denied;
  const { id, bindingId } = await context.params;
  const resolved = resolveRouter(id);
  if (!resolved.ok) return resolved.response;
  try {
    const result = await deleteDhcpStatic(
      { baseUrl: resolved.record.baseUrl, token: resolved.record.token },
      bindingId,
    );
    return NextResponse.json({ ok: true, result });
  } catch (error) {
    return toErrorResponse(error, "删除 DHCP 静态绑定失败。");
  }
}
