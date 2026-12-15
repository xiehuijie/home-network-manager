import { NextResponse } from "next/server";

import { buildDashboardOverview } from "@/lib/dashboard/overview";
import { getServerSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  try {
    const overview = buildDashboardOverview();
    return NextResponse.json({ ok: true, overview });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "加载仪表盘概览数据失败。" },
      { status: 500 },
    );
  }
}
