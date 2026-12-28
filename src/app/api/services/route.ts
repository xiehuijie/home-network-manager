import { NextResponse } from "next/server";

import { buildServicesApiPayload } from "@/lib/services/payload";
import { readServicesWorkspace, setTargetGatewayHosts } from "@/lib/services/store";
import { getServerSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }
  return NextResponse.json(buildServicesApiPayload(readServicesWorkspace()));
}

export async function PUT(request: Request) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  let body: { targetHostIds?: unknown };
  try {
    body = (await request.json()) as { targetHostIds?: unknown };
  } catch {
    return NextResponse.json({ ok: false, error: "请求体格式无效。" }, { status: 400 });
  }

  const hostIds = Array.isArray(body.targetHostIds)
    ? body.targetHostIds.filter((x): x is string => typeof x === "string")
    : [];

  const state = await setTargetGatewayHosts(hostIds);
  return NextResponse.json(buildServicesApiPayload(state));
}
