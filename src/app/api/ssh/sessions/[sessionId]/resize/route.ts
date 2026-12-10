import { NextResponse } from "next/server";

import { getServerSession } from "@/lib/session";
import { sshSessionManager } from "@/lib/ssh/session-manager";

export const runtime = "nodejs";

type RouteContext = {
  params: Promise<{ sessionId: string }>;
};

export async function POST(request: Request, context: RouteContext) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  const { sessionId } = await context.params;
  let body: { cols?: unknown; rows?: unknown };
  try {
    body = (await request.json()) as { cols?: unknown; rows?: unknown };
  } catch {
    return NextResponse.json({ ok: false, error: "请求体格式无效。" }, { status: 400 });
  }

  const cols = typeof body.cols === "number" ? body.cols : 120;
  const rows = typeof body.rows === "number" ? body.rows : 34;

  const ok = sshSessionManager.resize(sessionId, cols, rows);
  if (!ok) {
    return NextResponse.json({ ok: false, error: "终端会话不存在或已关闭。" }, { status: 404 });
  }

  return NextResponse.json({ ok: true });
}
