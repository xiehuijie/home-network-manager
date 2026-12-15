import { NextResponse } from "next/server";

import { buildProxyApiPayload } from "@/lib/proxy/payload";
import { controlMihomoServiceOnNode } from "@/lib/proxy/proxy-service";
import { getServerSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  let body: { hostId?: unknown; action?: unknown };
  try {
    body = (await request.json()) as { hostId?: unknown; action?: unknown };
  } catch {
    return NextResponse.json({ ok: false, error: "请求体格式无效。" }, { status: 400 });
  }

  const hostId = typeof body.hostId === "string" ? body.hostId.trim() : "";
  const action = body.action;
  if (!hostId || (action !== "start" && action !== "stop" && action !== "restart")) {
    return NextResponse.json({ ok: false, error: "参数无效。" }, { status: 400 });
  }

  try {
    const state = await controlMihomoServiceOnNode(hostId, action);
    return NextResponse.json(buildProxyApiPayload(state));
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "服务控制失败。" },
      { status: 500 },
    );
  }
}
