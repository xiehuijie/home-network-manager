import { NextResponse } from "next/server";

import { startDeployJob } from "@/lib/deploy/deploy-job-manager";
import { buildProxyApiPayload } from "@/lib/proxy/payload";
import { deployTransparentProxyToNodes } from "@/lib/proxy/proxy-service";
import { readTransparentProxyWorkspace } from "@/lib/proxy/store";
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

  const current = readTransparentProxyWorkspace();
  const effectiveIds = hostIds && hostIds.length > 0 ? hostIds : current.targetHostIds;
  if (effectiveIds.length === 0) {
    return NextResponse.json(
      { ok: false, error: "请先勾选至少一台透明代理目标节点后再下发。" },
      { status: 400 },
    );
  }

  const { alreadyRunning } = startDeployJob("proxy", async () => {
    const { state } = await deployTransparentProxyToNodes(effectiveIds);
    const overallOk = Boolean(state.lastDeploy?.overallOk);
    return {
      ok: overallOk,
      summary: overallOk
        ? "透明代理配置已下发至全部目标节点并成功启动 Mihomo。"
        : "部分节点下发失败，请查看页面底部执行日志。",
    };
  });

  return NextResponse.json({
    ...buildProxyApiPayload(readTransparentProxyWorkspace()),
    alreadyRunning,
  });
}
