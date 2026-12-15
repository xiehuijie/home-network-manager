import { NextResponse } from "next/server";

import { testMeshConnectivity } from "@/lib/mesh/service";
import { getServerSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  try {
    const state = await testMeshConnectivity();
    return NextResponse.json({ ok: true, state });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "组网互联互通测试失败。" },
      { status: 400 },
    );
  }
}
