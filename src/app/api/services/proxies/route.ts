import { NextResponse } from "next/server";

import { deleteProxyService, upsertProxyService } from "@/lib/services/store";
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
    const rawDomains = Array.isArray(body.domains)
      ? body.domains.map((d) => String(d))
      : typeof body.domains === "string"
        ? body.domains.split(/[,\s]+/)
        : [];

    const { state, proxy } = await upsertProxyService({
      id: typeof body.id === "string" ? body.id : undefined,
      name: typeof body.name === "string" ? body.name : "",
      enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
      domains: rawDomains,
      listenPort: body.listenPort !== undefined ? Number(body.listenPort) : undefined,
      upstreamScheme: body.upstreamScheme === "https" ? "https" : "http",
      upstreamHost: typeof body.upstreamHost === "string" ? body.upstreamHost : "",
      upstreamPort: Number(body.upstreamPort),
      websocketSupport:
        typeof body.websocketSupport === "boolean" ? body.websocketSupport : undefined,
      sslEnabled: typeof body.sslEnabled === "boolean" ? body.sslEnabled : undefined,
      sslCertId: typeof body.sslCertId === "string" ? body.sslCertId : undefined,
      forceHttps: typeof body.forceHttps === "boolean" ? body.forceHttps : undefined,
      http2: typeof body.http2 === "boolean" ? body.http2 : undefined,
      hsts: typeof body.hsts === "boolean" ? body.hsts : undefined,
      clientMaxBodySize:
        typeof body.clientMaxBodySize === "string" ? body.clientMaxBodySize : undefined,
      customNginxConfig:
        typeof body.customNginxConfig === "string" ? body.customNginxConfig : undefined,
    });

    return NextResponse.json({ ...buildServicesApiPayload(state), proxy });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "保存反向代理服务失败。" },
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
    return NextResponse.json({ ok: false, error: "缺少服务 ID。" }, { status: 400 });
  }

  const state = await deleteProxyService(id);
  return NextResponse.json(buildServicesApiPayload(state));
}
