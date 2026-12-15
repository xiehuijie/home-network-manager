import { NextResponse } from "next/server";

import { verifyNginxNodes } from "@/lib/services/gateway-service";
import { buildServicesApiPayload } from "@/lib/services/payload";
import { getServerSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  let body: { hostIds?: unknown } = {};
  try {
    body = (await request.json()) as { hostIds?: unknown };
  } catch {
    body = {};
  }

  const hostIds = Array.isArray(body.hostIds)
    ? body.hostIds.filter((x): x is string => typeof x === "string")
    : undefined;

  try {
    const { state, capabilities } = await verifyNginxNodes(hostIds);
    return NextResponse.json({
      ...buildServicesApiPayload(state),
      capabilities,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "检测目标 Nginx 节点失败。" },
      { status: 500 },
    );
  }
}
