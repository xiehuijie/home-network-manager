import { NextResponse } from "next/server";

import { buildLanProxyApiPayload } from "@/lib/lan-proxy/payload";
import { detectPreviewAccessContext } from "@/lib/preview/proxy-session";
import { getServerSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 内网反向代理注册表：读取全部已登记服务及其解析后的上游地址。 */
export async function GET(request: Request) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  try {
    return NextResponse.json(buildLanProxyApiPayload(detectPreviewAccessContext(request)));
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "读取内网服务注册表失败。" },
      { status: 500 },
    );
  }
}
