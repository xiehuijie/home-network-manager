import { NextResponse } from "next/server";

import { buildLanProxyApiPayload } from "@/lib/lan-proxy/payload";
import { setLanServiceProxyEnabled } from "@/lib/lan-proxy/registry";
import { detectPreviewAccessContext } from "@/lib/preview/proxy-session";
import { getServerSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 启用/停用某条内网服务的反向代理通道（自动注册记录不会被后续扫描覆盖此开关）。 */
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

  const id = typeof body.id === "string" ? body.id.trim() : "";
  if (!id) {
    return NextResponse.json({ ok: false, error: "缺少内网服务标识。" }, { status: 400 });
  }
  if (!setLanServiceProxyEnabled(id, body.enabled === true)) {
    return NextResponse.json({ ok: false, error: "未找到对应的内网服务记录。" }, { status: 404 });
  }

  return NextResponse.json(buildLanProxyApiPayload(detectPreviewAccessContext(request)));
}
