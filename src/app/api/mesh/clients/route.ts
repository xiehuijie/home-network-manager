import { NextResponse } from "next/server";

import { buildMeshApiPayload } from "@/lib/mesh/config-builder";
import { upsertMeshClient } from "@/lib/mesh/store";
import type { MeshClientLinkMode, MeshClientRouteMode } from "@/lib/mesh/types";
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

  try {
    if (body.linkMode !== undefined && body.linkMode !== "relay" && body.linkMode !== "direct") {
      return NextResponse.json(
        { ok: false, error: "组网方式参数无效，仅支持 relay 或 direct。" },
        { status: 400 },
      );
    }

    const { state, client } = upsertMeshClient({
      id: typeof body.id === "string" ? body.id : undefined,
      name: typeof body.name === "string" ? body.name : "",
      enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
      wgAddress: typeof body.wgAddress === "string" ? body.wgAddress : undefined,
      dns: typeof body.dns === "string" ? body.dns : undefined,
      routeMode:
        body.routeMode === "all" || body.routeMode === "lan"
          ? (body.routeMode as MeshClientRouteMode)
          : undefined,
      linkMode:
        body.linkMode === "relay" || body.linkMode === "direct"
          ? (body.linkMode as MeshClientLinkMode)
          : undefined,
      customAllowedIps:
        typeof body.customAllowedIps === "string" ? body.customAllowedIps : undefined,
      usePresharedKey: typeof body.usePresharedKey === "boolean" ? body.usePresharedKey : undefined,
      rotateKeys: body.rotateKeys === true,
    });

    return NextResponse.json({
      ok: true,
      client,
      state,
      ...buildMeshApiPayload(state),
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "保存漫游客户端失败。" },
      { status: 400 },
    );
  }
}
