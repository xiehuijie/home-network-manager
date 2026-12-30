import { NextResponse } from "next/server";

import { buildServicesApiPayload } from "@/lib/services/payload";
import {
  pruneOrphanedServiceHosts,
  readServicesWorkspace,
  setTargetGatewayHosts,
  updateDefaultSiteSettings,
} from "@/lib/services/store";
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
  return NextResponse.json(buildServicesApiPayload(pruneOrphanedServiceHosts(validHostIds)));
}

export async function PUT(request: Request) {
  const session = await getServerSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未授权访问。" }, { status: 401 });
  }

  let body: { targetHostIds?: unknown; defaultSite?: unknown };
  try {
    body = (await request.json()) as { targetHostIds?: unknown; defaultSite?: unknown };
  } catch {
    return NextResponse.json({ ok: false, error: "请求体格式无效。" }, { status: 400 });
  }

  const hasHostIds = Array.isArray(body.targetHostIds);
  const hasDefaultSite = body.defaultSite !== undefined;
  if (!hasHostIds && !hasDefaultSite) {
    return NextResponse.json(
      { ok: false, error: "请求体缺少 targetHostIds 或 defaultSite。" },
      { status: 400 },
    );
  }

  try {
    // 仅当显式传入数组时才更新目标主机，避免只改默认站点时误清空网关勾选
    let state = hasHostIds
      ? setTargetGatewayHosts(
          (body.targetHostIds as unknown[]).filter((x): x is string => typeof x === "string"),
        )
      : readServicesWorkspace();
    if (hasDefaultSite) {
      state = updateDefaultSiteSettings(body.defaultSite);
    }
    return NextResponse.json(buildServicesApiPayload(state));
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "保存服务管理设置失败。" },
      { status: 400 },
    );
  }
}
