import { NextResponse } from "next/server";

import { getServerSession } from "@/lib/session";
import { sshSessionManager } from "@/lib/ssh/session-manager";

export const runtime = "nodejs";

type RouteContext = {
  params: Promise<{ sessionId: string }>;
};

export async function GET(_request: Request, context: RouteContext) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  const { sessionId } = await context.params;
  const info = sshSessionManager.getSessionInfo(sessionId);
  if (!info) {
    return NextResponse.json({ ok: false, error: "终端会话不存在或已关闭。" }, { status: 404 });
  }

  return NextResponse.json({ ok: true, session: info });
}

export async function DELETE(_request: Request, context: RouteContext) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  const { sessionId } = await context.params;
  const closed = sshSessionManager.closeSession(sessionId);
  if (!closed) {
    return NextResponse.json({ ok: false, error: "终端会话不存在或已关闭。" }, { status: 404 });
  }

  return NextResponse.json({ ok: true });
}
