import { NextResponse } from "next/server";

import { getServerSession } from "@/lib/session";
import { sshSessionManager } from "@/lib/ssh/session-manager";

export const runtime = "nodejs";

export async function GET() {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  return NextResponse.json({
    ok: true,
    sessions: sshSessionManager.listSessions(),
  });
}

export async function POST(request: Request) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  let body: { hostId?: unknown; cols?: unknown; rows?: unknown; mode?: unknown };
  try {
    body = (await request.json()) as {
      hostId?: unknown;
      cols?: unknown;
      rows?: unknown;
      mode?: unknown;
    };
  } catch {
    return NextResponse.json({ ok: false, error: "请求体格式无效。" }, { status: 400 });
  }

  const hostId = typeof body.hostId === "string" ? body.hostId.trim() : "";
  if (!hostId) {
    return NextResponse.json({ ok: false, error: "缺少主机 ID。" }, { status: 400 });
  }

  const cols = typeof body.cols === "number" ? body.cols : 120;
  const rows = typeof body.rows === "number" ? body.rows : 34;
  const mode = body.mode === "ai-terminal" ? "ai-terminal" : "terminal";

  try {
    const terminalSession = await sshSessionManager.createSession(hostId, cols, rows, { mode });
    return NextResponse.json({ ok: true, session: terminalSession }, { status: 201 });
  } catch (err) {
    const typed = err as Error & {
      code?: string;
      fingerprint?: string;
      fingerprintStatus?: string;
    };
    return NextResponse.json(
      {
        ok: false,
        error: typed.message || "无法建立 SSH 终端会话。",
        code: typed.code,
        fingerprint: typed.fingerprint,
        fingerprintStatus: typed.fingerprintStatus,
      },
      { status: 400 },
    );
  }
}
