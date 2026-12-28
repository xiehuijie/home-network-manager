import { NextResponse } from "next/server";

import { buildProxyApiPayload } from "@/lib/proxy/payload";
import { deleteProxySubscription, upsertProxySubscription } from "@/lib/proxy/store";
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
    const state = await upsertProxySubscription({
      id: typeof body.id === "string" ? body.id : undefined,
      name: typeof body.name === "string" ? body.name : "",
      url: typeof body.url === "string" ? body.url : "",
      enabled: typeof body.enabled === "boolean" ? body.enabled : true,
      intervalSeconds:
        typeof body.intervalSeconds === "number"
          ? body.intervalSeconds
          : Number(body.intervalSeconds || 3600),
      healthCheckUrl: typeof body.healthCheckUrl === "string" ? body.healthCheckUrl : undefined,
    });
    return NextResponse.json(buildProxyApiPayload(state));
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "保存订阅源失败。" },
      { status: 400 },
    );
  }
}

export async function DELETE(request: Request) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  const url = new URL(request.url);
  const id = url.searchParams.get("id")?.trim();
  if (!id) {
    return NextResponse.json({ ok: false, error: "缺少订阅 ID。" }, { status: 400 });
  }
  const state = await deleteProxySubscription(id);
  return NextResponse.json(buildProxyApiPayload(state));
}
