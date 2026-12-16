import { NextResponse } from "next/server";

import { resolveAiTerminalApproval } from "@/lib/ai/terminal-agent";
import { getServerSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: "请求体格式无效。" }, { status: 400 });
  }

  const approvalId = typeof body.approvalId === "string" ? body.approvalId.trim() : "";
  const approved = body.approved === true;
  const note = typeof body.note === "string" ? body.note.trim() : undefined;

  if (!approvalId) {
    return NextResponse.json({ ok: false, error: "缺少审批 ID。" }, { status: 400 });
  }

  const resolved = resolveAiTerminalApproval(approvalId, approved, note);
  if (!resolved) {
    return NextResponse.json({ ok: false, error: "该审批请求已过期或已处理。" }, { status: 404 });
  }

  return NextResponse.json({ ok: true, approvalId, approved });
}
