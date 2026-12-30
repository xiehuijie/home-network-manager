import { NextResponse } from "next/server";

import { deleteStreamForward, upsertStreamForward } from "@/lib/services/store";
import type { StreamProtocol } from "@/lib/services/types";
import { getServerSession } from "@/lib/session";

import { buildServicesApiPayload } from "@/lib/services/payload";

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
    const protocol: StreamProtocol =
      body.protocol === "udp" || body.protocol === "both" ? body.protocol : "tcp";

    const { state, stream } = upsertStreamForward({
      id: typeof body.id === "string" ? body.id : undefined,
      name: typeof body.name === "string" ? body.name : "",
      enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
      listenPort: Number(body.listenPort),
      protocol,
      upstreamHost: typeof body.upstreamHost === "string" ? body.upstreamHost : "",
      upstreamPort: Number(body.upstreamPort),
      proxyTimeout: typeof body.proxyTimeout === "string" ? body.proxyTimeout : undefined,
      // 必须透传：启用/停用开关以 {...stream} 整体 POST，缺失会清空访问控制
      accessControl: body.accessControl,
    });

    return NextResponse.json({ ...buildServicesApiPayload(state), stream });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "保存端口转发失败。" },
      { status: 400 },
    );
  }
}

export async function DELETE(request: Request) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  const id = new URL(request.url).searchParams.get("id")?.trim();
  if (!id) {
    return NextResponse.json({ ok: false, error: "缺少转发规则 ID。" }, { status: 400 });
  }

  const state = deleteStreamForward(id);
  return NextResponse.json(buildServicesApiPayload(state));
}
