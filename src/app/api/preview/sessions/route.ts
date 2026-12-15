import { NextResponse } from "next/server";

import {
  createOrReusePreviewSession,
  type PreviewProxyMode,
  type PreviewProxyScheme,
} from "@/lib/preview/proxy-session";
import { getServerSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  let body: {
    title?: unknown;
    mode?: unknown;
    hostId?: unknown;
    targetHost?: unknown;
    targetPort?: unknown;
    scheme?: unknown;
    initialPath?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, error: "请求体格式无效。" }, { status: 400 });
  }

  const mode: PreviewProxyMode = body.mode === "direct" ? "direct" : "ssh";
  const scheme: PreviewProxyScheme = body.scheme === "https" ? "https" : "http";

  try {
    const created = createOrReusePreviewSession({
      title: typeof body.title === "string" ? body.title : "",
      mode,
      hostId: typeof body.hostId === "string" ? body.hostId : undefined,
      targetHost: typeof body.targetHost === "string" ? body.targetHost : undefined,
      targetPort: Number(body.targetPort),
      scheme,
      initialPath: typeof body.initialPath === "string" ? body.initialPath : "/",
    });

    return NextResponse.json({
      ok: true,
      token: created.session.token,
      previewUrl: created.previewUrl,
      session: {
        title: created.session.title,
        mode: created.session.mode,
        targetHost: created.session.targetHost,
        targetPort: created.session.targetPort,
        scheme: created.session.scheme,
      },
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "创建预览代理会话失败。" },
      { status: 400 },
    );
  }
}
