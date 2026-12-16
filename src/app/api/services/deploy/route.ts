import { NextResponse } from "next/server";

import { startDeployJob } from "@/lib/deploy/deploy-job-manager";
import { deployServicesToGateways } from "@/lib/services/gateway-service";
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

  let hostIds: string[] | undefined;
  try {
    const body = (await request.json().catch(() => ({}))) as { hostIds?: unknown };
    if (Array.isArray(body.hostIds)) {
      hostIds = body.hostIds.filter((x): x is string => typeof x === "string");
    }
  } catch {
    // ignore
  }

  const current = readServicesWorkspace();
  const effectiveIds = hostIds && hostIds.length > 0 ? hostIds : current.targetHostIds;
  if (effectiveIds.length === 0) {
    return NextResponse.json(
      { ok: false, error: "请先勾选至少一台目标 Nginx 节点后再下发。" },
      { status: 400 },
    );
  }

  const { alreadyRunning } = startDeployJob("services", async () => {
    const nextState = await deployServicesToGateways(effectiveIds);
    const overallOk = Boolean(nextState.lastDeploy?.overallOk);
    return {
      ok: overallOk,
      summary: overallOk
        ? "已将全局 Nginx 反向代理、端口转发及 SSL 证书推送至全部选定主机并重载生效。"
        : "部分节点下发失败，请查看页面底部下发日志。",
    };
  });

  return NextResponse.json({
    ...buildServicesApiPayload(readServicesWorkspace()),
    alreadyRunning,
  });
}
