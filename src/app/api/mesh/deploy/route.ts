import { NextResponse } from "next/server";

import { buildMeshApiPayload } from "@/lib/mesh/config-builder";
import { deployMeshConfig } from "@/lib/mesh/service";
import { getServerSession } from "@/lib/session";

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
    const state = await deployMeshConfig(hostIds);
    return NextResponse.json({ ok: true, state, ...buildMeshApiPayload(state) });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "下发组网配置失败。" },
      { status: 400 },
    );
  }
}
