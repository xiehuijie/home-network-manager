import { NextResponse } from "next/server";

import { startDeployJob } from "@/lib/deploy/deploy-job-manager";
import { verifyNginxNodes } from "@/lib/services/gateway-service";
import { buildServicesApiPayload } from "@/lib/services/payload";
import { readServicesWorkspace } from "@/lib/services/store";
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

  const current = readServicesWorkspace();
  const effectiveIds = hostIds && hostIds.length > 0 ? hostIds : current.targetHostIds;
  if (effectiveIds.length === 0) {
    return NextResponse.json(
      { ok: false, error: "请先勾选至少一台需要检测的目标节点。" },
      { status: 400 },
    );
  }

  const { alreadyRunning } = startDeployJob("services:verify", async () => {
    const { capabilities } = await verifyNginxNodes(effectiveIds);
    const caps = Object.values(capabilities);
    const readyCount = caps.filter((c) => c.ok).length;
    return {
      ok: readyCount === caps.length,
      summary:
        readyCount === caps.length
          ? `Nginx 环境检测完成：全部 ${readyCount} 台目标节点均满足要求。`
          : `Nginx 环境检测完成：${readyCount}/${caps.length} 台就绪，请检查存在缺项的节点。`,
    };
  });

  return NextResponse.json({
    ...buildServicesApiPayload(readServicesWorkspace()),
    alreadyRunning,
  });
}
