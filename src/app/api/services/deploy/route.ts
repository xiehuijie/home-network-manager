import { NextResponse } from "next/server";

import { deployServicesToGateways } from "@/lib/services/gateway-service";
import { getServerSession } from "@/lib/session";

import { buildServicesApiPayload } from "@/lib/services/payload";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  let hostIds: string[] | undefined;
  try {
    const body = (await request.json().catch(() => ({}))) as { hostIds?: unknown };
    if (Array.isArray(body.hostIds)) {
      hostIds = body.hostIds.filter((x): x is string => typeof x === "string");
    }
  } catch {
    // ignore
  }

  try {
    const state = await deployServicesToGateways(hostIds);
    return NextResponse.json(buildServicesApiPayload(state));
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "下发 Nginx 服务配置失败。" },
      { status: 400 },
    );
  }
}
