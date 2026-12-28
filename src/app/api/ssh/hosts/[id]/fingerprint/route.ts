import { NextResponse } from "next/server";

import { getServerSession } from "@/lib/session";
import { setSshHostTrustedFingerprint } from "@/lib/ssh/store";

export const runtime = "nodejs";

type RouteContext = {
  params: Promise<{ id: string }>;
};

export async function PUT(request: Request, context: RouteContext) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  const { id } = await context.params;
  let body: { fingerprint?: unknown };
  try {
    body = (await request.json()) as { fingerprint?: unknown };
  } catch {
    return NextResponse.json({ ok: false, error: "请求体格式无效。" }, { status: 400 });
  }

  const fingerprint = typeof body.fingerprint === "string" ? body.fingerprint.trim() : "";
  const updated = await setSshHostTrustedFingerprint(id, fingerprint || undefined);
  if (!updated) {
    return NextResponse.json({ ok: false, error: "未找到该主机配置。" }, { status: 404 });
  }

  return NextResponse.json({ ok: true, host: updated });
}

export async function DELETE(_request: Request, context: RouteContext) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  const { id } = await context.params;
  const updated = await setSshHostTrustedFingerprint(id, undefined);
  if (!updated) {
    return NextResponse.json({ ok: false, error: "未找到该主机配置。" }, { status: 404 });
  }

  return NextResponse.json({ ok: true, host: updated });
}
