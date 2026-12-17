import { NextResponse } from "next/server";

import { buildProxyApiPayload } from "@/lib/proxy/payload";
import {
  pruneOrphanedProxyHosts,
  readTransparentProxyWorkspace,
  setProxyTargetHosts,
  updateProxyGlobalConfig,
} from "@/lib/proxy/store";
import type { ProxyGlobalConfig } from "@/lib/proxy/types";
import { getServerSession } from "@/lib/session";
import { listSshHostRecords } from "@/lib/ssh/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }
  const validHostIds = new Set(listSshHostRecords().map((h) => h.id));
  return NextResponse.json(buildProxyApiPayload(pruneOrphanedProxyHosts(validHostIds)));
}

export async function PUT(request: Request) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  let body: { targetHostIds?: unknown; config?: unknown };
  try {
    body = (await request.json()) as { targetHostIds?: unknown; config?: unknown };
  } catch {
    return NextResponse.json({ ok: false, error: "请求体格式无效。" }, { status: 400 });
  }

  let state = readTransparentProxyWorkspace();
  if (Array.isArray(body.targetHostIds)) {
    const ids = body.targetHostIds.filter((x): x is string => typeof x === "string");
    state = setProxyTargetHosts(ids);
  }
  if (body.config && typeof body.config === "object") {
    state = updateProxyGlobalConfig(body.config as Partial<ProxyGlobalConfig>);
  }

  return NextResponse.json(buildProxyApiPayload(state));
}
