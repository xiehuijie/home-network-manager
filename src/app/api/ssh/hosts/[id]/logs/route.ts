import { NextResponse } from "next/server";

import { getServerSession } from "@/lib/session";
import { collectHostSshAuditLogs } from "@/lib/ssh/log-analyzer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ id: string }>;
};

export async function GET(_request: Request, context: RouteContext) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  const { id } = await context.params;
  try {
    const report = await collectHostSshAuditLogs(id);
    return NextResponse.json({ ok: true, report });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : "读取 SSH 审计日志失败。",
      },
      { status: 400 },
    );
  }
}
