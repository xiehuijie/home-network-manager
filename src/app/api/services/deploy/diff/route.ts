import { NextResponse } from "next/server";

import { previewServicesDeployDiff } from "@/lib/services/gateway-service";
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
    const plan = await previewServicesDeployDiff(hostIds);
    return NextResponse.json({ ok: true, plan });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "拉取服务管理配置差分失败。" },
      { status: 400 },
    );
  }
}
