import { NextResponse } from "next/server";

import { buildLanProxyApiPayload } from "@/lib/lan-proxy/payload";
import { deleteLanService, upsertManualLanService } from "@/lib/lan-proxy/registry";
import type { LanServiceCategory, LanServiceUpsertInput } from "@/lib/lan-proxy/types";
import { detectPreviewAccessContext } from "@/lib/preview/proxy-session";
import { getServerSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CATEGORIES: LanServiceCategory[] = ["ddns", "clash", "docker", "router", "panel", "other"];

/** 新增或编辑一条手动登记的内网服务。 */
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

  const category = typeof body.category === "string" ? body.category : undefined;
  const input: LanServiceUpsertInput = {
    id: typeof body.id === "string" ? body.id : undefined,
    name: typeof body.name === "string" ? body.name : "",
    description: typeof body.description === "string" ? body.description : undefined,
    category: CATEGORIES.includes(category as LanServiceCategory)
      ? (category as LanServiceCategory)
      : undefined,
    accessMode: body.accessMode === "ssh" ? "ssh" : "direct",
    hostId: typeof body.hostId === "string" ? body.hostId : undefined,
    upstreamHostPolicy:
      body.upstreamHostPolicy === "endpoint" || body.upstreamHostPolicy === "loopback"
        ? body.upstreamHostPolicy
        : "custom",
    customHost: typeof body.customHost === "string" ? body.customHost : undefined,
    port: Number(body.port),
    scheme: body.scheme === "https" ? "https" : "http",
    initialPath: typeof body.initialPath === "string" ? body.initialPath : "/",
    query: typeof body.query === "string" ? body.query : undefined,
    proxyEnabled: body.proxyEnabled !== false,
  };

  try {
    upsertManualLanService(input);
    return NextResponse.json(buildLanProxyApiPayload(detectPreviewAccessContext(request)));
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "保存内网服务失败。" },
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
    return NextResponse.json({ ok: false, error: "缺少内网服务标识。" }, { status: 400 });
  }
  if (!deleteLanService(id)) {
    return NextResponse.json({ ok: false, error: "未找到要删除的内网服务记录。" }, { status: 404 });
  }

  return NextResponse.json(buildLanProxyApiPayload(detectPreviewAccessContext(request)));
}
