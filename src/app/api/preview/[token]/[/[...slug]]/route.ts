import { NextResponse } from "next/server";

import { forwardPreviewRequest } from "@/lib/preview/proxy-handler";
import { getPreviewSession } from "@/lib/preview/proxy-session";
import { getServerSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ token: string; slug?: string[] }>;
};

async function handleProxy(request: Request, context: RouteContext): Promise<Response> {
  const auth = await getServerSession();
  if (!auth) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  const { token, slug = [] } = await context.params;
  const session = getPreviewSession(token);
  if (!session) {
    return new Response(
      `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>预览会话已过期</title></head><body style="font-family:system-ui;padding:32px;color:#475569"><h3>预览会话已过期或不存在</h3><p>请关闭弹窗后重新点击预览按钮打开。</p></body></html>`,
      { status: 404, headers: { "content-type": "text/html; charset=utf-8" } },
    );
  }

  // 若访问 `/api/preview/<token>` 无尾斜杠，重定向到 `/api/preview/<token>/` 以保证相对路径解析正确
  const reqUrl = new URL(request.url);
  if (slug.length === 0 && !reqUrl.pathname.endsWith("/")) {
    return NextResponse.redirect(
      new URL(`${reqUrl.pathname}/${reqUrl.search}`, reqUrl.origin),
      307,
    );
  }

  return forwardPreviewRequest(request, session, slug);
}

export const GET = handleProxy;
export const POST = handleProxy;
export const PUT = handleProxy;
export const PATCH = handleProxy;
export const DELETE = handleProxy;
export const HEAD = handleProxy;
export const OPTIONS = handleProxy;
