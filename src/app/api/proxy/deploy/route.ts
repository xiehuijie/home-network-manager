import { NextResponse } from "next/server";

import { buildProxyApiPayload } from "@/lib/proxy/payload";
import { deployTransparentProxyToNodes } from "@/lib/proxy/proxy-service";
import { getServerSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  let body: { hostIds?: unknown } = {};
  try {
    body = (await request.json()) as { hostIds?: unknown };
  } catch {
    body = {};
  }

  const hostIds = Array.isArray(body.hostIds)
    ? body.hostIds.filter((x): x is string => typeof x === "string")
    : undefined;

  try {
    const { state, results } = await deployTransparentProxyToNodes(hostIds);
    return NextResponse.json({
      ...buildProxyApiPayload(state),
      results,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "下发透明代理配置失败。" },
      { status: 500 },
    );
  }
}
