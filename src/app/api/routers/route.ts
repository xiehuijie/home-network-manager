import { NextResponse } from "next/server";

import { guardSession, readJsonBody, toErrorResponse } from "@/lib/router/http";
import { routerMonitor } from "@/lib/router/monitor";
import { createRouter, listRouters } from "@/lib/router/store";

export const runtime = "nodejs";

export async function GET() {
  const denied = await guardSession();
  if (denied) return denied;
  return NextResponse.json({ ok: true, routers: listRouters() });
}

export async function POST(request: Request) {
  const denied = await guardSession();
  if (denied) return denied;

  const body = await readJsonBody(request);
  if (!body) {
    return NextResponse.json({ ok: false, error: "请求体格式无效。" }, { status: 400 });
  }

  try {
    const created = createRouter({
      name: typeof body.name === "string" ? body.name : "",
      baseUrl: typeof body.baseUrl === "string" ? body.baseUrl : "",
      username: typeof body.username === "string" ? body.username : "",
      password: typeof body.password === "string" ? body.password : "",
      tags: Array.isArray(body.tags)
        ? body.tags.filter((item): item is string => typeof item === "string")
        : [],
      description: typeof body.description === "string" ? body.description : undefined,
    });
    routerMonitor.handleRouterConfigChanged(created.id);
    return NextResponse.json({ ok: true, router: created }, { status: 201 });
  } catch (error) {
    return toErrorResponse(error, "路由器配置无效。");
  }
}
