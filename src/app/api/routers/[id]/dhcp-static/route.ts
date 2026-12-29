import { NextResponse } from "next/server";

import {
  assertDhcpStaticInput,
  guardSession,
  parseDhcpStaticInput,
  readJsonBody,
  resolveRouter,
  toErrorResponse,
} from "@/lib/router/http";
import { createDhcpStatic, listDhcpStatic } from "@/lib/router/ikuai-client";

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
    const result = await listDhcpStatic({
      baseUrl: resolved.record.baseUrl,
      token: resolved.record.token,
    });
    return NextResponse.json({ ok: true, bindings: result.items, total: result.total });
  } catch (error) {
    return toErrorResponse(error, "读取 DHCP 静态绑定失败。");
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
    const input = parseDhcpStaticInput(body);
    assertDhcpStaticInput(input);
    const result = await createDhcpStatic(
      { baseUrl: resolved.record.baseUrl, token: resolved.record.token },
      input,
    );
    return NextResponse.json({ ok: true, result });
  } catch (error) {
    return toErrorResponse(error, "创建 DHCP 静态绑定失败。");
  }
}
